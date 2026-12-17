//! Cancellable, bounded delivery. A worker owns exactly one opt-in lifetime.
//! Success requires the receiver's explicit acknowledgment, including on duplicate retries.
use super::{Activity, now};
use serde_json::Value;
use std::time::{Duration, Instant};

const ENDPOINT: &str = "https://oyabrowser.com/api/telemetry/keel/ping";
const TIMEOUT: Duration = Duration::from_secs(10);
const TICK: Duration = Duration::from_secs(60);
const PRESENCE: Duration = Duration::from_secs(24 * 60 * 60);
const RETRY_MAX: Duration = Duration::from_secs(60 * 60);
const ACK_LIMIT: usize = 1024;

async fn deliver(client: &reqwest::Client, body: &Value) -> Option<()> {
    let mut response = client.post(ENDPOINT).json(body).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > ACK_LIMIT {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    (serde_json::from_slice::<Value>(&bytes).ok()?["ok"] == true).then_some(())
}

fn checkpoint(owner: &Activity, generation: u64) -> Option<(usize, Value)> {
    let mut state = owner.lock();
    let live = state.active(generation)?;
    let wall = now();
    live.advance(wall);
    owner.store.save(&live.book).ok()?;
    Some(live.book.batch(wall))
}

fn acknowledge(owner: &Activity, generation: u64, payload: &Value) {
    let mut state = owner.lock();
    if let Some(live) = state.active(generation) {
        live.book.acknowledge(payload);
        let _ = owner.store.save(&live.book);
    }
}

/// No redirects, credentials, detached requests or send-on-exit. Keep daily checkpoints
/// running on a blocking worker even if a network delivery is backing off.
pub(super) async fn run(owner: Activity, generation: u64) {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .build()
        .ok();
    let mut presence = Instant::now();
    let mut retry = Instant::now();
    let mut delay = TICK;
    loop {
        let copy = owner.clone();
        let ready =
            tauri::async_runtime::spawn_blocking(move || checkpoint(&copy, generation)).await;
        if let Ok(Some((count, payload))) = ready
            && let Some(client) = &client
            && Instant::now() >= retry
            && (count > 0 || Instant::now() >= presence)
            && owner.generation() == generation
        {
            if deliver(client, &payload).await.is_some() {
                let copy = owner.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    acknowledge(&copy, generation, &payload)
                })
                .await;
                presence = Instant::now() + PRESENCE;
                delay = TICK;
            } else {
                retry = Instant::now() + delay;
                delay = (delay * 2).min(RETRY_MAX);
            }
        }
        tokio::time::sleep(TICK).await;
    }
}
