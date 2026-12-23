//! Opening a pull request waits for the checkout's turn to end instead of refusing it.
//!
//! The designed flow puts Open on screen while a turn still holds the checkout: the agent's
//! `gh pr create` is refused, a review starts, the agent is told to end its turn, and the person
//! clicks Open before it has. Refusing that click was the whole failure — on the one machine
//! measured, every task publication ever attempted (2 of 2) ended "An agent is still working in
//! this checkout". So a publish takes the checkout as a writer the moment it is free, says who
//! it is waiting on while it waits, can be cancelled, and gives up at a ceiling.
use crate::lock::Locked;
use crate::serve::{AppState, Held};
use camino::Utf8PathBuf;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long Open waits for the checkout. Longer than a review's five minutes because what it
/// waits on is a whole turn and its gate's tail, which legitimately run for minutes.
pub(crate) const PUBLISH_WAIT: Duration = Duration::from_secs(15 * 60);
/// How often the reservation is tried again: it is the real claim, so it waits on exactly what
/// would refuse, another daemon's lock included, and needs no signal from any of them.
const POLL: Duration = Duration::from_millis(500);
/// What a cancelled wait says, and what the receipt handler recognises to record it as stopped.
pub(crate) const CANCELLED: &str = "Waiting was cancelled. Nothing was opened.";
const SECONDS_PER_MINUTE: u64 = 60;

/// Who holds the checkout while Open waits. The page turns it into words ("this lane's turn",
/// another lane's title); the daemon only knows the kind and the lane id.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Holder {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
}

struct Entry {
    holder: Option<Holder>,
    stop: Arc<AtomicBool>,
}

fn waiting() -> &'static Mutex<HashMap<String, Entry>> {
    static WAITING: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    WAITING.get_or_init(Default::default)
}

/// Removes a receipt's entry however its wait ends — taken, cancelled, ceiling, refused.
struct Registered(String);
impl Drop for Registered {
    fn drop(&mut self) {
        waiting().locked().remove(&self.0);
    }
}

/// Who a publication is waiting on right now; nothing once it holds the checkout or ended.
pub(crate) fn holder(receipt: &str) -> Option<Holder> {
    waiting()
        .locked()
        .get(receipt)
        .and_then(|entry| entry.holder.clone())
}

/// Ends a wait that has not yet taken the checkout. False when there is none, so a cancel that
/// arrives after the push started is refused rather than reported as having stopped it.
pub(crate) fn cancel(receipt: &str) -> bool {
    waiting().locked().get(receipt).is_some_and(|entry| {
        entry.stop.store(true, Ordering::Relaxed);
        true
    })
}

/// Whether a claim was refused because something is using the checkout, which is worth waiting
/// out, rather than because the checkout itself could not be reserved, which is not.
fn busy(why: &str) -> bool {
    why == crate::checkout_activity::BUSY
        || why.contains("editing this working tree")
        || why.starts_with("This feature already has a turn running")
}

fn holder_of(state: &AppState, checkout: &camino::Utf8Path) -> Holder {
    match state.writer_of(checkout) {
        Some(lane) if lane.starts_with("term:") => Holder {
            kind: "terminal",
            lane: None,
        },
        Some(lane) if lane.starts_with("keel:") => Holder {
            kind: "keel",
            lane: None,
        },
        Some(lane) => Holder {
            kind: "lane",
            lane: Some(lane),
        },
        // Refused with nothing in this daemon's claims: another window or daemon holds it.
        None => Holder {
            kind: "window",
            lane: None,
        },
    }
}

/// Takes `checkout` as a writer under `key` as soon as nothing else is writing it. Readers do
/// not block it: a publish pushes a captured commit and never touches the working tree.
pub(crate) async fn reserve_when_free(
    state: Arc<AppState>,
    checkout: Utf8PathBuf,
    key: String,
    receipt: String,
) -> Result<Held, String> {
    reserve_within(state, checkout, key, receipt, PUBLISH_WAIT).await
}

async fn reserve_within(
    state: Arc<AppState>,
    checkout: Utf8PathBuf,
    key: String,
    receipt: String,
    ceiling: Duration,
) -> Result<Held, String> {
    let stop = Arc::new(AtomicBool::new(false));
    waiting().locked().insert(
        receipt.clone(),
        Entry {
            holder: None,
            stop: stop.clone(),
        },
    );
    let _registered = Registered(receipt.clone());
    let started = Instant::now();
    let mut unnamed = false;
    loop {
        let (s, c, k) = (state.clone(), checkout.clone(), key.clone());
        let tried = crate::serve::in_blocking(move || match s.claim(&k, &c, true) {
            Ok(token) => Ok(Ok(token)),
            Err(why) if busy(&why) => Ok(Err(holder_of(&s, &c))),
            Err(why) => Err(why),
        })
        .await?;
        let held_by = match tried {
            // A cancel that landed while the claim was being taken said it stopped this, so it
            // must have: the claim is given back unused.
            Ok(token) if stop.load(Ordering::Relaxed) => {
                drop(Held::new(state, key, token));
                return Err(CANCELLED.into());
            }
            Ok(token) => return Ok(Held::new(state, key, token)),
            Err(held_by) => held_by,
        };
        // Nobody named is another window — or a turn that ended between the refusal and the
        // question, which the next try takes. Believed only when it is said twice.
        let ended = held_by.kind == "window" && !unnamed;
        unnamed = held_by.kind == "window";
        if !ended && let Some(entry) = waiting().locked().get_mut(&receipt) {
            entry.holder = Some(held_by);
        }
        if stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        if started.elapsed() >= ceiling {
            return Err(format!(
                "Stopped waiting after {} minutes: the checkout is still in use. Nothing was \
                 opened. Open the pull request again to wait again.",
                ceiling.as_secs() / SECONDS_PER_MINUTE
            ));
        }
        tokio::time::sleep(POLL).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use camino::Utf8Path;

    fn checkout() -> (tempfile::TempDir, Arc<AppState>, Utf8PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = Utf8Path::from_path(dir.path()).unwrap().to_owned();
        (dir, Arc::new(AppState::new(path.clone())), path)
    }

    /// The case that refused every recorded publish: Open clicked while the lane's turn still
    /// holds the checkout. It waits, names the turn, and takes the checkout when the turn ends.
    #[tokio::test]
    async fn a_busy_checkout_publishes_when_its_turn_ends() {
        let (_dir, state, path) = checkout();
        let token = state.claim("lane-a", &path, true).unwrap();
        let waiter = tokio::spawn(reserve_when_free(
            state.clone(),
            path.clone(),
            "keel:pr:test".into(),
            "receipt-busy".into(),
        ));
        tokio::time::sleep(POLL * 2).await;
        assert_eq!(
            holder("receipt-busy"),
            Some(Holder {
                kind: "lane",
                lane: Some("lane-a".into())
            })
        );
        state.release("lane-a", token);
        let held = tokio::time::timeout(POLL * 4, waiter)
            .await
            .expect("the wait ended when the turn did")
            .unwrap();
        assert!(held.is_ok());
        assert_eq!(holder("receipt-busy"), None);
    }

    #[tokio::test]
    async fn cancel_ends_the_wait_and_opens_nothing() {
        let (_dir, state, path) = checkout();
        let _token = state.claim("lane-a", &path, true).unwrap();
        let waiter = tokio::spawn(reserve_when_free(
            state.clone(),
            path.clone(),
            "keel:pr:test".into(),
            "receipt-cancel".into(),
        ));
        tokio::time::sleep(POLL).await;
        assert!(cancel("receipt-cancel"));
        let ended = tokio::time::timeout(POLL * 4, waiter)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(ended.err().as_deref(), Some(CANCELLED));
        assert!(!cancel("receipt-cancel"), "nothing is left to cancel");
    }

    #[tokio::test]
    async fn the_wait_gives_up_at_its_ceiling() {
        let (_dir, state, path) = checkout();
        let _token = state.claim("term:session", &path, true).unwrap();
        let ended = reserve_within(
            state.clone(),
            path.clone(),
            "keel:pr:test".into(),
            "receipt-ceiling".into(),
            Duration::ZERO,
        )
        .await;
        assert!(ended.err().unwrap().starts_with("Stopped waiting after"));
        assert_eq!(holder("receipt-ceiling"), None);
    }

    /// A lane that only reads (planning beside the edit) cannot move the commit being pushed.
    #[tokio::test]
    async fn a_reader_turn_does_not_block_publish() {
        let (_dir, state, path) = checkout();
        let _reader = state.claim("planning", &path, false).unwrap();
        let held = tokio::time::timeout(
            POLL,
            reserve_when_free(
                state.clone(),
                path.clone(),
                "keel:pr:test".into(),
                "receipt-reader".into(),
            ),
        )
        .await
        .expect("a reader is not waited on");
        assert!(held.is_ok());
    }

    #[test]
    fn a_terminal_and_keels_own_work_are_named_by_kind() {
        let (_dir, state, path) = checkout();
        let _token = state.claim("term:abc", &path, true).unwrap();
        assert_eq!(holder_of(&state, &path).kind, "terminal");
    }
}
