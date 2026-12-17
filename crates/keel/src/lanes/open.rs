//! A phone requests a Chat lane. Only the desktop saves the layout and the phone waits
//! for its publication, so a retry can never create an invisible second conversation.
use super::{Lane, published};
use crate::{lock::Locked, serve::AppState};
use axum::{Json, extract::State, http::StatusCode};
use keel_workspace::{Follows, Session};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};

const WAIT: Duration = Duration::from_secs(6);
const POLL: Duration = Duration::from_millis(80);
const UUID_LEN: usize = 36;
const DASHES: [usize; 4] = [8, 13, 18, 23];
type Error = (StatusCode, &'static str);

/// The client chooses a retry identity. Only the computer may supply a title or live status.
#[derive(Deserialize)]
pub struct Request {
    id: String,
    provider: String,
    session: Option<String>,
    wt: Option<String>,
}

impl Request {
    fn valid(&self) -> bool {
        self.id.len() == UUID_LEN
            && self.id.bytes().enumerate().all(|(i, c)| {
                if DASHES.contains(&i) {
                    c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            })
            && Follows::from_query(Some(&self.provider)).is_ok()
            && (self.session.is_some() || self.wt.is_none())
    }

    fn matches(&self, lane: &Lane) -> bool {
        lane.agent == self.provider
            && lane.wt == self.wt
            && match &self.session {
                Some(s) => lane.known && lane.session.as_ref() == Some(s),
                None => lane.id == self.id && lane.interface == "chat",
            }
    }

    fn resolve<'a>(&self, sessions: &'a [Session]) -> Result<Option<&'a Session>, Error> {
        let Some(session) = &self.session else {
            return Ok(None);
        };
        sessions
            .iter()
            .find(|s| s.provider == self.provider && s.id == *session && s.wt == self.wt)
            .map(Some)
            .ok_or((
                StatusCode::NOT_FOUND,
                "This session is no longer in History. Refresh and try again.",
            ))
    }

    fn published_id(&self) -> Option<String> {
        published()
            .locked()
            .iter()
            .find(|lane| self.matches(lane))
            .map(|l| l.id.clone())
    }
}

/// Open a desktop-owned conversation or ask the current window to adopt it. No command
/// is run on open. Returning a lane requires the desktop to have published that exact match.
pub async fn open(
    State(state): State<Arc<AppState>>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, Error> {
    // no-blocking: api_sessions offloads discovery. Publication checks read memory and sleep asynchronously.
    if !state.project_open() || !request.valid() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Choose a project and an available agent.",
        ));
    }
    if let Some(lane) = request.published_id() {
        return Ok(Json(json!({"lane":lane})));
    }
    let history = if request.session.is_some() {
        crate::serve::api_sessions(State(state.clone())).await.0
    } else {
        Vec::new()
    };
    let session = request.resolve(&history)?;
    if !state.project_open() {
        return Err((StatusCode::CONFLICT, "Open the project on your computer."));
    }
    let data = json!({
        "id":request.id, "provider":request.provider, "session":request.session, "wt":request.wt,
        "title":session.and_then(|s| s.title.as_deref()), "live":session.is_some_and(|s| s.live),
        "revision":session.map(|s| s.title_revision), "source":session.and_then(|s| s.title_source),
    });
    crate::events::emit("lane.open", None, data);
    let until = tokio::time::Instant::now() + WAIT;
    while tokio::time::Instant::now() < until {
        if let Some(lane) = request.published_id() {
            return Ok(Json(json!({"lane":lane})));
        }
        tokio::time::sleep(POLL).await;
    }
    Err((
        StatusCode::SERVICE_UNAVAILABLE,
        "Open this project in the latest desktop app, then try again.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(agent: &str) -> Request {
        Request {
            id: "8300d417-218f-47ad-90e1-60de1046be28".into(),
            provider: agent.into(),
            session: None,
            wt: None,
        }
    }

    #[test]
    fn only_a_valid_new_lane_or_an_exact_history_match_can_be_opened() {
        for agent in ["claude", "codex"] {
            let mut r = request(agent);
            assert!(r.valid());
            let mut l = Lane {
                id: r.id.clone(),
                agent: agent.into(),
                interface: "chat".into(),
                ..Lane::default()
            };
            assert!(r.matches(&l));
            r.wt = Some("tree".into());
            assert!(!r.valid());
            r.session = Some("known".into());
            l.session = r.session.clone();
            l.known = true;
            assert!(!r.matches(&l));
            l.wt = r.wt.clone();
            assert!(r.matches(&l));
            let mut history = Session::known(agent, "known", "/example");
            assert!(r.resolve(std::slice::from_ref(&history)).is_err());
            history.wt = r.wt.clone();
            assert!(r.resolve(&[history]).unwrap().is_some());
        }
    }

    #[test]
    fn arbitrary_lane_ids_and_unknown_providers_are_refused() {
        let mut r = request("claude");
        r.id = "../other".into();
        assert!(!r.valid());
        assert!(!request("unknown").valid());
    }
}
