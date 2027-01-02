//! A paired phone can ask the desktop to open one existing agent terminal. Only the desktop
//! starts the CLI. No command, filesystem path or permission override travels in the request.
#[cfg(test)]
#[path = "terminal_tests.rs"]
mod tests;

use super::{Lane, published};
use crate::{events, lock::Locked, serve::AppState, tasks, term};
use axum::{Json, extract::State, http::StatusCode};
use camino::Utf8Path;
use keel_workspace::{Follows, Real};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::OnceCell,
    time::{sleep, timeout},
};

const WAIT: Duration = Duration::from_secs(8);
const POLL: Duration = Duration::from_millis(80);
type Error = (StatusCode, &'static str);
type Outcome = Result<(), Error>;
type Opening = OnceCell<Outcome>;
const CHANGED: Error = (
    StatusCode::CONFLICT,
    "This session changed. Return Home and open it again.",
);
const BUSY: Error = (
    StatusCode::CONFLICT,
    "This session is in use. Check it on your computer.",
);
const DESKTOP: Error = (
    StatusCode::SERVICE_UNAVAILABLE,
    "Open this lane on your computer, then reconnect.",
);
const UNCERTAIN: Error = (
    StatusCode::CONFLICT,
    "Couldn’t verify this session. Open it on your computer.",
);

/// A snapshot of the exact destination the person was viewing, including a preassigned new ID.
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Request {
    lane: String,
    provider: String,
    session: String,
    known: bool,
    wt: Option<String>,
}

/// Advertise support from the computer so older installations and other agents offer a
/// manual fallback. An advertised capability never replaces the launch-time checks.
pub(super) fn supported(lane: &Lane) -> bool {
    lane.interface == "terminal"
        && matches!(lane.agent.as_str(), "claude" | "codex")
        && lane
            .session
            .as_deref()
            .is_some_and(|session| term::plausible_session(&lane.agent, session))
        && !lane.elsewhere
        && (!lane.isolated || lane.wt.is_some())
}

impl Request {
    fn matches(&self, lanes: &[Lane]) -> bool {
        let mut found = lanes.iter().filter(|l| {
            l.id == self.lane
                || (l.agent == self.provider && l.session.as_ref() == Some(&self.session))
        });
        let Some(l) = found.next() else { return false };
        found.next().is_none()
            && !self.lane.is_empty()
            && l.id == self.lane
            && supported(l)
            && l.agent == self.provider
            && l.session.as_ref() == Some(&self.session)
            && self.known == l.known
            && l.wt == self.wt
    }

    fn current(&self, state: &AppState) -> Outcome {
        if !state.project_open() || !self.matches(&published().locked()) {
            return Err(CHANGED);
        }
        Ok(())
    }

    fn idle(&self, state: &AppState) -> Outcome {
        if state.has_turn(&self.lane)
            || state.has_turn(&format!("term:{}", self.session))
            || term::live(&self.session)
        {
            return Err(BUSY);
        }
        Ok(())
    }

    /// History alone does not establish ownership after a handoff, or when a checkout was moved.
    fn verify(&self, state: &AppState) -> Outcome {
        let repo = state.repo();
        let dir = state.checkout(self.wt.as_deref()).map_err(|_| UNCERTAIN)?;
        tasks::guard(&repo, &self.lane, &dir).map_err(|_| UNCERTAIN)?;
        let registered = self.owner(&repo, &dir).map_err(|_| UNCERTAIN)?;
        let agent = Follows::from_query(Some(&self.provider)).map_err(|_| CHANGED)?;
        let exists = agent.locate(&dir, &self.session).is_some();
        let external = agent == Follows::Claude
            && keel_workspace::claude_home()
                .is_some_and(|home| keel_workspace::status(&home, &self.session).is_some());
        self.resumable(registered, exists, external)
    }

    fn resumable(&self, registered: bool, exists: bool, external: bool) -> Outcome {
        if external {
            return Err(BUSY);
        }
        if self.known != exists || (!self.known && registered) {
            return Err(UNCERTAIN);
        }
        Ok(())
    }

    fn owner(&self, root: &Utf8Path, dir: &Utf8Path) -> Result<bool, String> {
        let lane = tasks::for_lane(root, &self.lane)?;
        let session = tasks::for_session(root, &self.session, dir)?;
        if lane.is_none() && session.is_none() {
            return Ok(false);
        }
        let expected = tasks::Source {
            lane: self.lane.clone(),
            provider: self.provider.clone(),
            session: self.session.clone(),
            wt: self.wt.clone(),
            checkout: dir.real().map_err(|e| e.to_string())?.to_string(),
        };
        if session.is_some_and(|t| Some(t.id) == lane && t.owner == expected) {
            return Ok(true);
        }
        Err("Task ownership changed".into())
    }

    async fn start(&self, state: Arc<AppState>) -> Outcome {
        let deadline = SystemTime::now() + WAIT;
        self.idle(&state)?;
        let (request, project) = (self.clone(), state.clone());
        crate::serve::in_blocking(move || request.verify(&project)).await?;
        self.current(&state)?;
        if term::attached(&self.lane) {
            return Ok(());
        }
        self.idle(&state)?;
        let expires = deadline
            .duration_since(UNIX_EPOCH)
            .map_err(|_| DESKTOP)?
            .as_millis();
        events::emit(
            "terminal.open",
            None,
            json!({"target":self, "expires":expires}),
        );
        loop {
            self.current(&state)?;
            if term::attached(&self.lane) {
                return Ok(());
            }
            sleep(POLL).await;
        }
    }
}

/// Concurrent taps and paired phones share a single live attempt. Weak entries cannot keep
/// a finished request alive or turn a later explicit restart into a cached success.
fn opening(request: &Request) -> Arc<Opening> {
    static OPENING: OnceLock<Mutex<HashMap<Request, Weak<Opening>>>> = OnceLock::new();
    let mut all = OPENING.get_or_init(Default::default).locked();
    all.retain(|_, v| v.strong_count() > 0);
    if let Some(existing) = all.get(request).and_then(Weak::upgrade) {
        return existing;
    }
    let cell = Arc::new(OnceCell::new());
    all.insert(request.clone(), Arc::downgrade(&cell));
    cell
}

/// POST /api/term/open returns only once a new watch can attach. Reading a watch never starts work.
pub async fn open(
    State(state): State<Arc<AppState>>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, Error> {
    // no-blocking: ownership and provider transcript discovery are offloaded by Request::start.
    request.current(&state)?;
    if !term::attached(&request.lane) {
        let flight = opening(&request);
        (*flight
            .get_or_init(|| async {
                timeout(WAIT, request.start(state))
                    .await
                    .unwrap_or(Err(DESKTOP))
            })
            .await)?;
    }
    Ok(Json(json!({"lane": request.lane})))
}
