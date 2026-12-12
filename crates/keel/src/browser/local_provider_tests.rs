//! Signed macOS discovery is shared by every Keel provider. Only OS discovery and tabs are faked.
use super::{retirement::*, *};
use crate::askmcp::browser_gate_tests::{provider_open, provider_query};
use crate::browser::{
    bindings,
    preference::{self, Backend},
};
use crate::serve::AppState;
use keel_workspace::Real;
use std::{cell::RefCell, collections::VecDeque, sync::Arc};

tokio::task_local! {
    /// Each fresh connection owns one script. An extra discovery fails before any host access.
    pub(in crate::browser) static DISCOVERY: RefCell<VecDeque<Client>>;
}

const FIRST: &str = "https://example.test/first";
const SECOND: &str = "https://example.test/second";
const AFTER_RESTART: &str = "https://example.test/restarted";

/// Only a restart should replace the first open with another new tab.
fn first_session() -> Vec<Step> {
    vec![
        ("open_tab", json!({"url":FIRST}), Ok(json!({"tab_id":22}))),
        ("switch_tab", json!({"tab_id":22}), Ok(json!({"tab_id":22}))),
        ("navigate", json!({"url":SECOND}), Ok(json!({"url":SECOND}))),
    ]
}

/// Route the generated provider config through Keel's actual tool handler on every open.
async fn open(state: &Arc<AppState>, provider: &str, lane: &str, terminal: bool, url: &str) {
    let reply = provider_open(state, provider_query(provider, lane, terminal), url).await;
    assert_eq!(reply["isError"], false, "{provider}: {reply}");
    let identity = &reply["structuredContent"]["identity"];
    assert_eq!(identity["selected"], "local_oya");
    assert_eq!(identity["lane"], lane);
}

/// A changed listener invalidates the old tab without dispatching another operation to it.
async fn restart(lane: &str) {
    let binding = bindings::get(lane).unwrap();
    let mut page = binding.page.lock().await;
    page.client.as_mut().unwrap().fixture_listener(|_, _| Ok(0));
}

/// Keep the two scripts scoped to this task, with no cross-test preference or provider configuration.
async fn check_provider(state: &Arc<AppState>, provider: &str, terminal: bool) {
    let root = state.repo().real().unwrap();
    let lane = format!("provider-{provider}-{terminal}");
    bindings::prepare(&root, &lane, provider, "session", false).unwrap();
    preference::set_lane(&root, &lane, Backend::LocalOya).unwrap();
    let (first, before, old) = scripted(first_session()).await;
    let (second, after, new) = scripted(vec![(
        "open_tab",
        json!({"url":AFTER_RESTART}),
        Ok(json!({"tab_id":23})),
    )])
    .await;
    let clients = [first.signed_fixture(), second.signed_fixture()];
    DISCOVERY
        .scope(RefCell::new(clients.into()), async {
            open(state, provider, &lane, terminal, FIRST).await;
            open(state, provider, &lane, terminal, SECOND).await;
            assert!(before.steps.lock().unwrap().is_empty());
            restart(&lane).await;
            open(state, provider, &lane, terminal, AFTER_RESTART).await;
            assert!(after.steps.lock().unwrap().is_empty());
        })
        .await;
    bindings::release(&lane, bindings::id(&lane).as_deref());
    preference::clear_lane(&root, &lane).unwrap();
    assert_closed(&after).await;
    old.abort();
    new.abort();
}

#[tokio::test]
async fn selected_oya_connects_reuses_and_recovers_for_each_provider() {
    let _guard = crate::approve::tests::lock().await;
    let dir = tempfile::tempdir().unwrap();
    let root = camino::Utf8Path::from_path(dir.path())
        .unwrap()
        .real()
        .unwrap();
    std::fs::create_dir(root.join(".git")).unwrap();
    crate::permissions::set_trusted(&root, true).unwrap();
    let state = Arc::new(AppState::new(root.clone()));
    for (provider, terminal) in [
        ("claude", false),
        ("antigravity", false),
        ("antigravity", true),
        ("codex", false),
    ] {
        check_provider(&state, provider, terminal).await;
    }
    crate::permissions::set_trusted(&root, false).unwrap();
}
