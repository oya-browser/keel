//! Browser preference APIs report installation and connection separately without exposing credentials.
use super::{
    bindings, detection,
    preference::{self, Backend},
};
use crate::serve::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
type Failure = (StatusCode, String);
#[derive(Default, Deserialize)]
pub(crate) struct Request {
    pub lane: Option<String>,
}
#[derive(Serialize)]
pub(crate) struct Status {
    selected: Option<Backend>,
    revision: u64,
    installation: Option<detection::Installation>,
    /// Whether Oya Browser exists for this OS. The page hides every Oya choice when it does not,
    /// and makes no OS check of its own.
    oya_offered: bool,
    detection_error: Option<String>,
    connection_state: String,
    connection_message: String,
    effective: bindings::Effective,
}
/// Reading status cannot launch Oya, inspect provider settings, or create an agent session.
fn lane_status(binding: Option<&bindings::Binding>) -> (String, String) {
    if let Some(binding) = binding {
        let Ok(page) = binding.page.try_lock() else {
            return ("busy".into(), "Waiting for Oya Browser…".into());
        };
        if page.connected() {
            return ("ready".into(), "Connected to Oya Browser.".into());
        }
        if let Some(error) = &page.connection_error {
            return ("unavailable".into(), error.clone());
        }
    }
    let idle = if cfg!(target_os = "macos") {
        "Connects automatically on first use."
    } else {
        "Open Oya Browser before the first browser step."
    };
    ("idle".into(), idle.into())
}

/// Reading the selected lane never starts a browser or opens a tab.
pub(crate) async fn status(
    State(state): State<Arc<AppState>>,
    Query(query): Query<Request>,
) -> Result<Json<Status>, Failure> {
    let project = state.repo();
    let (here, lane) = (project.clone(), query.lane.clone());
    let (preference, installation, detection_error, effective) =
        crate::serve::in_blocking(move || {
            let preference = preference::read()?;
            let (installation, error) = match detection::installed() {
                Ok(value) => (value, None),
                Err(error) => (None, Some(error)),
            };
            // Keyed by the real path, as every other reader of a lane's choice is.
            use keel_workspace::Real;
            let here = here.real().unwrap_or(here);
            let effective = bindings::effective(&here, lane.as_deref());
            Ok((preference, installation, error, effective))
        })
        .await
        .map_err(bad)?;
    let binding = query.lane.as_deref().and_then(bindings::get);
    let (connection_state, connection_message) = if effective.backend != Some(Backend::LocalOya) {
        ("not_used".into(), String::new())
    } else if detection_error.is_some() {
        (
            "unavailable".into(),
            "Couldn’t check for Oya Browser.".into(),
        )
    } else if installation.is_none() {
        (
            "unavailable".into(),
            "Local Oya Browser wasn’t found.".into(),
        )
    } else {
        lane_status(binding.as_deref())
    };
    Ok(Json(Status {
        selected: preference.selected,
        revision: preference.revision,
        installation,
        oya_offered: detection::OFFERED,
        detection_error,
        connection_state,
        connection_message,
        effective,
    }))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Save {
    /// `null` is "Ask each lane".
    selected: Option<Backend>,
    revision: u64,
}
/// Saving a default never replaces a running conversation's captured browser binding.
pub(crate) async fn save(Json(body): Json<Save>) -> Result<Json<serde_json::Value>, Failure> {
    crate::serve::in_blocking(move || preference::save(body.selected, body.revision))
        .await
        .map(|p| Json(serde_json::json!({"selected":p.selected,"revision":p.revision})))
        .map_err(bad)
}
/// Focus only this binding's owned tab through Oya's authenticated ownership-enforcing adapter.
pub(crate) async fn show(
    State(state): State<Arc<AppState>>,
    Query(query): Query<Request>,
) -> Result<Json<String>, Failure> {
    let lane = query
        .lane
        .ok_or_else(|| bad("A lane is required.".into()))?;
    let binding =
        bindings::get(&lane).ok_or_else(|| bad("This session has no browser binding.".into()))?;
    uses_oya(&state, &binding).await?;
    let mut page = binding
        .page
        .try_lock()
        .map_err(|_| bad("A browser operation is still pending.".into()))?;
    page.show().await.map(Json).map_err(bad)
}
/// Only a lane whose browser is Oya, in this project, reaches Oya's tabs from here.
async fn uses_oya(state: &AppState, binding: &bindings::Binding) -> Result<(), Failure> {
    use keel_workspace::Real;
    let (repo, project, lane) = (state.repo(), binding.project.clone(), binding.lane.clone());
    let oya = crate::serve::in_blocking(move || {
        repo.real().ok().as_ref() == Some(&project)
            && preference::resolve(&project, &lane).ok().flatten() == Some(Backend::LocalOya)
    })
    .await;
    if oya {
        Ok(())
    } else {
        Err(bad("This lane is not using Oya Browser.".into()))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Lane {
    backend: Backend,
}
/// `POST /api/browser/lane?lane=`: the Browser tab's "Browse in" switch. Applies to the lane's next
/// browser step, in every session it runs; a step already running finishes where it started.
pub(crate) async fn set_lane(
    State(state): State<Arc<AppState>>,
    Query(query): Query<Request>,
    Json(body): Json<Lane>,
) -> Result<Json<bool>, Failure> {
    use keel_workspace::Real;
    let lane = query
        .lane
        .ok_or_else(|| bad("A lane is required.".into()))?;
    let repo = state.repo();
    let changed = lane.clone();
    crate::serve::in_blocking(move || {
        let project = repo.real().map_err(|e| e.to_string())?;
        preference::set_lane(&project, &lane, body.backend)
    })
    .await
    .map_err(bad)?;
    bindings::changed(&changed);
    Ok(Json(true))
}

fn bad(error: String) -> Failure {
    (StatusCode::CONFLICT, error)
}

/// Retry only the handshake. Never navigate or discard a healthy lane’s tab.
pub(crate) async fn reconnect(
    State(state): State<Arc<AppState>>,
    Query(query): Query<Request>,
) -> Result<Json<bool>, Failure> {
    let lane = query
        .lane
        .ok_or_else(|| bad("A lane is required.".into()))?;
    let binding =
        bindings::get(&lane).ok_or_else(|| bad("This session has no browser binding.".into()))?;
    uses_oya(&state, &binding).await?;
    let mut page = binding
        .page
        .try_lock()
        .map_err(|_| bad("A browser operation is still pending.".into()))?;
    page.retire_stale().await;
    if !page.connected() {
        let result = bindings::connect(&binding, &mut page).await;
        drop(page);
        bindings::changed(&lane);
        result.map_err(bad)?;
    }
    Ok(Json(true))
}
