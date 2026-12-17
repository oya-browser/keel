//! Opaque per-process browser bindings: which session a lane's browser calls belong to. Which
//! browser runs a call is the lane's choice, resolved per call (`preference::resolve`).
use super::{
    Op, connection, detection,
    local::Page,
    preference::{self, Backend},
};
use crate::lock::Locked;
use camino::{Utf8Path, Utf8PathBuf};
use keel_workspace::Real;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
const BINDING_LIMIT: usize = 256;
const NONCE_BYTES: usize = 24;
pub(super) struct Binding {
    pub id: String,
    pub lane: String,
    pub session: Mutex<String>,
    pub project: Utf8PathBuf,
    pub provider: String,
    pub page: tokio::sync::Mutex<Page>,
    pub references: Mutex<super::references::References>,
}
#[derive(Default)]
struct Registry {
    by_lane: HashMap<String, Arc<Binding>>,
}
fn registry() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}
/// On launch/resume: a fresh unguessable id ties this lane's browser calls to this session.
pub(crate) fn prepare(
    project: &Utf8Path,
    lane: &str,
    provider: &str,
    session: &str,
    resume: bool,
) -> Result<(), String> {
    let project = project.real().map_err(|e| e.to_string())?;
    let mut registry = registry().locked();
    if let Some(old) = registry.by_lane.get(lane)
        && old.project == project
        && old.provider == provider
        && (crate::term::owned_pid(lane).is_some()
            || (resume && old.session.locked().as_str() == session))
    {
        return Ok(());
    }
    if registry.by_lane.len() >= BINDING_LIMIT && !registry.by_lane.contains_key(lane) {
        return Err(
            "Browser session capacity reached. Close an inactive lane before starting another."
                .into(),
        );
    }
    let mut random = [0; NONCE_BYTES];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let id = random.iter().map(|b| format!("{b:02x}")).collect();
    registry.by_lane.insert(
        lane.into(),
        Arc::new(Binding {
            id,
            lane: lane.into(),
            session: Mutex::new(session.into()),
            project,
            provider: provider.into(),
            page: Default::default(),
            references: Default::default(),
        }),
    );
    drop(registry);
    changed(lane);
    Ok(())
}
pub(super) fn changed(lane: &str) {
    if let Some(binding) = get(lane) {
        binding.references.locked().invalidate();
    }
    crate::events::emit("browser.binding", None, serde_json::json!({"lane":lane}));
}
pub(crate) fn id(lane: &str) -> Option<String> {
    registry().locked().by_lane.get(lane).map(|b| b.id.clone())
}
pub(super) fn get(lane: &str) -> Option<Arc<Binding>> {
    registry().locked().by_lane.get(lane).cloned()
}
/// A missing marker is accepted only for legacy embedded sessions that have no new binding.
pub(super) fn authorize(
    project: &Utf8Path,
    lane: &str,
    id: Option<&str>,
) -> Result<Option<Arc<Binding>>, String> {
    let binding = get(lane);
    let project = project.real().map_err(|e| e.to_string())?;
    match binding {
        Some(binding) if id==Some(binding.id.as_str())&&binding.project==project=>Ok(Some(binding)),
        None if id.is_none()=>Ok(None),
        _=>Err("This browser request belongs to an expired or different session. Reopen the intended conversation; no browser action ran.".into()),
    }
}
pub(crate) fn alias(lane: &str, session: &str) -> Result<(), String> {
    if let Some(binding) = get(lane) {
        *binding.session.locked() = session.into();
    }
    Ok(())
}
pub(crate) fn release(lane: &str, id: Option<&str>) {
    let mut registry = registry().locked();
    if registry
        .by_lane
        .get(lane)
        .is_some_and(|binding| Some(binding.id.as_str()) == id)
    {
        registry.by_lane.remove(lane);
        drop(registry);
        changed(lane);
    }
}
/// The same words whichever browser the lane uses: the person chooses it, per lane, and can change
/// it between two calls, so text naming one would be wrong the moment they switch.
pub(crate) fn instructions(_lane: Option<&str>) -> String {
    "Browse only with Keel's browser_* tools. The person chooses, per lane, whether they run inside \
     Keel or in their own Oya Browser, and Keel may ask them the first time; never switch browsers \
     yourself, and when a call fails, report it rather than replaying an uncertain action."
        .into()
}

/// A phone may wait for one capture. Revalidate the exact browser and lease after that wait.
async fn controlled(
    binding: &Binding,
    stream: u64,
) -> Result<tokio::sync::MutexGuard<'_, Page>, String> {
    let page = tokio::time::timeout(PAGE_WAIT, binding.page.lock())
        .await
        .map_err(|_| "The browser is busy. Check the page before trying again.")?;
    if !super::drive::controls(binding, stream) {
        return Err("Take control of this page again.".into());
    }
    if !page.connected()
        || preference::resolve(&binding.project, &binding.lane)? != Some(Backend::LocalOya)
    {
        return Err("Open this page again on the computer.".into());
    }
    Ok(page)
}

/// Serialize taps and keys with captures in the verified local tab.
pub(super) async fn control(
    binding: Arc<Binding>,
    stream: u64,
    op: Op,
) -> Result<super::Output, String> {
    controlled(&binding, stream).await?.run(op).await
}

/// Cancel unsent keys when control changes. Never return browser diagnostics for private input.
pub(super) async fn local_keys(
    binding: Arc<Binding>,
    stream: u64,
    keys: Vec<String>,
) -> Result<(), String> {
    let mut page = controlled(&binding, stream).await?;
    page.press_all(&keys, || super::drive::controls(&binding, stream))
        .await
        .map_err(|_| "Typing unconfirmed. Check the page before typing again.".into())
}

/// How long a call waits for the one before it in the same tab.
const PAGE_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// An op the person's own hand sends: the phone watching or driving the page.
pub(super) async fn local(binding: Arc<Binding>, op: Op) -> Result<super::Output, String> {
    run(binding, op, false).await
}

/// An op the agent sends. Whether the person has taken the browser is asked again once the tab
/// is this call's: the call may have waited behind another, and a lease granted during that wait
/// must still keep the agent's hand off a page the person is typing a password into.
pub(super) async fn agent(binding: Arc<Binding>, op: Op) -> Result<super::Output, String> {
    run(binding, op, true).await
}

async fn run(binding: Arc<Binding>, op: Op, agent: bool) -> Result<super::Output, String> {
    // Waits its turn briefly rather than failing at once: a phone watching the page takes a
    // picture every second, and the agent's call landing on one must not be refused for it.
    let mut page = tokio::time::timeout(PAGE_WAIT, binding.page.lock())
        .await
        .map_err(|_| "Another browser operation is still pending in this session.")?;
    if agent && super::drive::driven(&binding.lane) {
        return Err(super::drive::DRIVEN.into());
    }
    let navigated = matches!(&op, Op::Open { .. });
    if navigated {
        page.retire_stale().await;
    }
    if !page.connected() {
        if !agent || !navigated {
            return Err(
                "Open a page with browser_open to connect this lane to Oya Browser.".into(),
            );
        }
        if let Err(error) = connect(&binding, &mut page).await {
            drop(page);
            changed(&binding.lane);
            return Err(error);
        }
    }
    check_owner(&binding, agent)?;
    let result = page.run(op).await;
    let disconnected = !page.connected();
    drop(page);
    if navigated || disconnected {
        changed(&binding.lane);
    }
    result
}
/// The lane may have been replaced or handed to the person during startup.
fn check_owner(binding: &Binding, agent: bool) -> Result<(), String> {
    if id(&binding.lane).as_deref() != Some(&binding.id) {
        return Err("This lane’s browser session has ended.".into());
    }
    if agent && super::drive::driven(&binding.lane) {
        return Err(super::drive::DRIVEN.into());
    }
    Ok(())
}

/// Only an explicit retry or an open in a selected local lane can start Oya.
pub(super) async fn connect(binding: &Binding, page: &mut Page) -> Result<(), String> {
    check_owner(binding, true)?;
    changed(&binding.lane);
    let result = establish(binding, page).await;
    if let Err(why) = &result {
        page.reset();
        page.connection_error = Some(why.clone());
    }
    result
}

/// Verify the binding and selection again after discovery and the MCP handshake.
async fn establish(binding: &Binding, page: &mut Page) -> Result<(), String> {
    let (project, lane) = (binding.project.clone(), binding.lane.clone());
    #[cfg(all(test, target_os = "macos"))]
    if let Ok(client) = super::local::DISCOVERY.try_with(|clients| clients.borrow_mut().pop_front())
    {
        return page.connect(client.expect("unexpected discovery")).await;
    }
    let (cancel, _held) = tokio::sync::oneshot::channel::<()>();
    let connection = crate::serve::in_blocking(move || {
        let installation = detection::installed()?.ok_or("Oya Browser is no longer installed.")?;
        if preference::resolve(&project, &lane)? != Some(Backend::LocalOya) {
            return Err("The browser selected for this lane changed.".into());
        }
        connection::discover_while(&project, &installation, || !cancel.is_closed())
    })
    .await?;
    check_owner(binding, true)?;
    page.connect(connection::Client::new(connection)?).await?;
    let (project, lane) = (binding.project.clone(), binding.lane.clone());
    if crate::serve::in_blocking(move || preference::resolve(&project, &lane)).await?
        != Some(Backend::LocalOya)
    {
        return Err("The browser selected for this lane changed.".into());
    }
    check_owner(binding, true)
}

/// What the Browser tab shows for a lane: the browser its next call would use — `None` when it
/// has not chosen and will ask — and whether that is the lane's own choice or the device's.
#[derive(Serialize)]
pub(crate) struct Effective {
    pub backend: Option<Backend>,
    /// `lane`, `default` (the device's "Always …"), or `none` (asks on the next browser step).
    pub source: &'static str,
    pub binding: Option<String>,
    pub url: Option<String>,
    pub busy: bool,
}
pub(crate) fn effective(project: &Utf8Path, lane: Option<&str>) -> Effective {
    let own = lane.and_then(|l| preference::lane_only(project, l).ok().flatten());
    let backend = lane.and_then(|l| preference::resolve(project, l).ok().flatten());
    let source = match (own, backend) {
        (Some(_), _) => "lane",
        (None, Some(_)) => "default",
        _ => "none",
    };
    let binding = lane.and_then(get);
    let (url, busy) = match binding.as_ref().map(|b| b.page.try_lock()) {
        Some(Ok(page)) => (page.url.clone(), false),
        Some(Err(_)) => (None, true),
        None => (None, false),
    };
    Effective {
        backend,
        source,
        binding: binding.map(|b| b.id.clone()),
        url,
        busy,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_and_foreign_bindings_cannot_control_the_current_lane() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let project = Utf8Path::from_path(root.path()).unwrap().real().unwrap();
        let lane = "browser-binding-fixture";
        let binding = Arc::new(Binding {
            id: "current".into(),
            lane: lane.into(),
            session: Mutex::new("session".into()),
            project: project.clone(),
            provider: "codex".into(),
            page: Default::default(),
            references: Default::default(),
        });
        registry().locked().by_lane.insert(lane.into(), binding);
        assert!(authorize(&project, lane, Some("current")).is_ok());
        assert!(authorize(&project, lane, Some("expired")).is_err());
        assert!(authorize(&project, lane, None).is_err());
        assert!(
            authorize(
                Utf8Path::from_path(other.path()).unwrap(),
                lane,
                Some("current")
            )
            .is_err()
        );
        release(lane, Some("expired"));
        assert!(get(lane).is_some());
        release(lane, Some("current"));
        assert!(get(lane).is_none());
    }
}
