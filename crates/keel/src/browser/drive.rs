//! A lane's browser as a paired phone sees it: the page's picture, sent while someone watches.
//!
//! An agent that reaches a sign-in page can go no further, and a person away from their desk
//! could read that it was stuck and do nothing about it. This is the first half of the answer:
//! the phone sees the page. Capturing happens only while a phone has the stream open, through
//! the browser the lane already chose, and never raises a question about which browser to use.
//!
//! The second half is the person taking the browser over. One driver at a time: while the person
//! drives, every `browser_*` call the agent makes is refused with what to do instead, and the
//! page is sized to the phone so a desktop page is something a thumb can use. The lease belongs
//! to the phone's open stream, so it ends when the phone goes by any path, and after five quiet
//! minutes. What the person types is sent to the page and written down nowhere.

use super::{Op, bindings, frame, preference};
use crate::lock::Locked;
use crate::serve::AppState;
use axum::extract::{Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use std::sync::Arc;

/// How often the page is photographed while a phone watches.
const EVERY: std::time::Duration = std::time::Duration::from_secs(1);
/// Failed captures in a row before the phone is told why: one miss is the agent using the
/// browser at that moment, and the last picture is still the page.
const MISSES: u32 = 3;

/// How long a person may hold the browser without touching it before it goes back to the agent.
const IDLE: std::time::Duration = std::time::Duration::from_secs(5 * 60);
/// The most typed at once: a password, a code, a sentence.
const TEXT_CAP: usize = 2000;
/// What the agent is told while the person drives. It says what happened, that nothing ran, and
/// closes the routes an agent would otherwise take around it.
pub(super) const DRIVEN: &str = "The person is driving this lane's browser from their phone. Nothing ran. Don't use another browser or fetch the site another way. Say you're waiting; after they hand it back, read the page again first, because it has changed.";

/// Who is driving a lane's browser: the watch stream that took it, and when it last acted.
struct Driver {
    stream: u64,
    binding: Option<String>,
    last: std::time::Instant,
}

/// The watch streams that are open, and the lane each watches. A lease is only ever given to
/// one of these: taken for a stream that had just closed, or never existed, it was a lease
/// nothing would ever end, and the lane's agent was refused its browser for good.
fn streams() -> &'static std::sync::Mutex<std::collections::HashMap<u64, String>> {
    static STREAMS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<u64, String>>> =
        std::sync::OnceLock::new();
    STREAMS.get_or_init(Default::default)
}

/// Whether `stream` is open and watching `lane`.
fn watching(stream: u64, lane: &str) -> bool {
    streams().locked().get(&stream).is_some_and(|l| l == lane)
}

impl Driver {
    /// Whether this lease is `stream`'s to give up. No stream named means whoever holds it.
    fn is(&self, stream: Option<u64>) -> bool {
        stream.is_none_or(|asking| asking == self.stream)
    }
}

fn drivers() -> &'static std::sync::Mutex<std::collections::HashMap<String, Driver>> {
    static DRIVERS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Driver>>,
    > = std::sync::OnceLock::new();
    DRIVERS.get_or_init(Default::default)
}

/// Whether a person is driving the lane's browser right now: the agent's calls are refused.
pub(super) fn driven(lane: &str) -> bool {
    let lease = drivers()
        .locked()
        .get(lane)
        .map(|driver| (driver.stream, driver.last.elapsed()));
    let Some((stream, quiet)) = lease else {
        return false;
    };
    // Checked where the agent asks, so a lease ends even if nothing is running its stream's
    // loop: one that has sat idle, or whose stream is gone, is given back here and now.
    let live = watching(stream, lane);
    if live && quiet <= IDLE {
        return true;
    }
    release(lane, Some(stream));
    false
}

/// Give the browser back to the agent. `stream` limits it to that stream's own lease; without
/// one it is given back whoever holds it (Hand back, and the computer taking it back).
/// Everything the agent knew about the page is forgotten, since the person changed it.
fn release(lane: &str, stream: Option<u64>) -> bool {
    let mut held = drivers().locked();
    if !held.get(lane).is_some_and(|driver| driver.is(stream)) {
        return false;
    }
    held.remove(lane);
    drop(held);
    bindings::changed(lane);
    crate::events::emit(
        "browser.driver",
        None,
        serde_json::json!({ "lane": lane, "driving": false }),
    );
    true
}

/// A stream's lease on its lane, given back when the stream ends by any path.
struct Lease {
    lane: String,
    stream: u64,
}

impl Drop for Lease {
    fn drop(&mut self) {
        streams().locked().remove(&self.stream);
        release(&self.lane, Some(self.stream));
    }
}

/// A replacement session or a change of driver revokes queued input, including mid-typing.
pub(super) fn controls(binding: &bindings::Binding, stream: u64) -> bool {
    let lane = &binding.lane;
    watching(stream, lane)
        && bindings::id(lane).as_deref() == Some(&binding.id)
        && drivers().locked().get(lane).is_some_and(|d| {
            d.stream == stream
                && d.last.elapsed() <= IDLE
                && d.binding.as_ref() == Some(&binding.id)
        })
}

/// One dispatch only. The browser may report a failed action alongside an identity.
async fn act(state: &AppState, input: &Input, op: Op) -> Result<super::Output, String> {
    let lane = &input.lane;
    let bound = bindings::get(lane).ok_or("No page is open in this lane.")?;
    let backend =
        preference::resolve(&state.repo(), lane)?.ok_or("No page is open in this lane.")?;
    if !controls(&bound, input.stream) {
        return Err("Take control of this page again.".into());
    }
    let output = if backend == preference::Backend::LocalOya {
        bindings::control(bound, input.stream, op).await?
    } else {
        super::embedded_as(lane, op, true).await?
    };
    if output.ok == Some(false) {
        return Err("The browser could not confirm this action. Check the page.".into());
    }
    Ok(output)
}

/// Whether the lane's agent has a browser at all: what puts a Browser tab on a phone's lane.
pub(crate) fn has_browser(lane: &str) -> bool {
    bindings::get(lane).is_some()
}

#[derive(serde::Deserialize)]
pub struct Watched {
    lane: String,
}

/// The lane's page as a PNG, through the browser the lane chose. No card is raised: a lane that
/// has not chosen a browser has no page to show.
async fn capture(state: &AppState, lane: &str) -> Result<Vec<u8>, String> {
    const NO_PAGE: &str = "No page is open in this lane.";
    let bound = bindings::get(lane).ok_or(NO_PAGE)?;
    let backend = preference::resolve(&state.repo(), lane)?.ok_or(NO_PAGE)?;
    let output = if backend == preference::Backend::LocalOya {
        bindings::local(bound, Op::Screenshot).await?
    } else {
        super::embedded_as(lane, Op::Screenshot, true).await?
    };
    // The browser's own reason when it has one: "could not" tells nobody which of the reasons.
    let said = output.text.trim().to_string();
    let image = output.image.ok_or(if said.is_empty() {
        "This browser could not take a picture of the page.".to_string()
    } else {
        said
    })?;
    // Its real size, checked before a byte of it is decoded: the picture is the browser's.
    image.dimensions()?;
    base64::engine::general_purpose::STANDARD
        .decode(image.data)
        .map_err(|_| "The page's picture could not be read.".to_string())
}

/// `GET /api/browser/watch?lane=`: the lane's page, about once a second, for as long as the
/// stream is open. `frame` carries a JPEG (base64) with its size and the page's; `unavailable`
/// carries the reason there is no picture. A picture that has not changed is not sent again.
pub async fn watch(State(state): State<Arc<AppState>>, Query(q): Query<Watched>) -> Response {
    // no-blocking: the capture is the browser's, and the encoding runs under `serve::blocking`.
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, std::convert::Infallible>>(1);
    static STREAMS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let stream = STREAMS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    tokio::spawn(async move {
        // Whatever this stream took is given back when it ends: the phone left, was revoked,
        // lost its connection, or the daemon is going.
        streams().locked().insert(stream, q.lane.clone());
        let _lease = Lease {
            lane: q.lane.clone(),
            stream,
        };
        let (mut sent, mut said, mut misses) = (0u64, String::new(), 0u32);
        let mut told = String::new();
        loop {
            // Who is driving, said first and whenever it changes. `stream` is what this phone
            // names when it takes control, so a lease can only be this stream's.
            let driving = {
                let mut held = drivers().locked();
                let idle = held
                    .get(&q.lane)
                    .is_some_and(|d| d.stream == stream && d.last.elapsed() > IDLE);
                drop(held);
                if idle {
                    release(&q.lane, Some(stream));
                }
                held = drivers().locked();
                match held.get(&q.lane) {
                    Some(d) if d.stream == stream => "you",
                    Some(_) => "other",
                    None if idle => "idle",
                    None => "agent",
                }
            };
            if told != driving {
                told = driving.to_string();
                // A change of driver is a change of page size: the next picture is sent whatever.
                sent = 0;
                let typing = matches!(
                    preference::resolve(&state.repo(), &q.lane),
                    Ok(Some(preference::Backend::LocalOya))
                );
                let data =
                    serde_json::json!({ "stream": stream, "driving": driving, "typing": typing });
                if tx
                    .send(Ok(Event::default().event("state").data(data.to_string())))
                    .await
                    .is_err()
                {
                    return;
                }
                if driving == "idle" {
                    told = "agent".into();
                }
            }
            // Sharp enough to read zoomed in while this phone drives; a glance otherwise.
            let detail = if driving == "you" {
                frame::Detail::Sharp
            } else {
                frame::Detail::Glance
            };
            let event = match capture(&state, &q.lane).await {
                Ok(png) => {
                    misses = 0;
                    said.clear();
                    let made = crate::serve::blocking(
                        move || frame::jpeg(&png, detail),
                        Err("The page's picture could not be made smaller.".into()),
                    )
                    .await;
                    made.ok().and_then(|frame| {
                        use std::hash::{Hash, Hasher};
                        let mut hasher = std::collections::hash_map::DefaultHasher::new();
                        frame.jpeg.hash(&mut hasher);
                        let hash = hasher.finish();
                        // The same picture again: nothing to send, and nothing spent sending it.
                        (std::mem::replace(&mut sent, hash) != hash).then(|| {
                            let data = serde_json::json!({
                                "w": frame.width, "h": frame.height,
                                "page_w": frame.page.0, "page_h": frame.page.1,
                                "jpeg": base64::engine::general_purpose::STANDARD.encode(&frame.jpeg),
                            });
                            Event::default().event("frame").data(data.to_string())
                        })
                    })
                }
                Err(why) => {
                    misses += 1;
                    // Said once per reason, and only once it has lasted.
                    (misses >= MISSES && std::mem::replace(&mut said, why.clone()) != why).then(
                        || {
                            sent = 0;
                            // No page yet is not a fault: it is told apart, so the phone can say
                            // what the tab is for rather than repeat an error meant for the agent.
                            let kind = if why.starts_with("No page is open")
                                || why.contains("browser_open")
                            {
                                "no-page"
                            } else {
                                "unavailable"
                            };
                            let data = serde_json::json!({ "reason": why, "kind": kind });
                            Event::default().event("unavailable").data(data.to_string())
                        },
                    )
                }
            };
            // An awaited send into a channel of one: a slow phone slows the capturing, and a
            // phone that has gone ends it.
            if let Some(event) = event
                && tx.send(Ok(event)).await.is_err()
            {
                return;
            }
            tokio::select! {
                () = tokio::time::sleep(EVERY) => {}
                () = tx.closed() => return,
            }
        }
    });
    Sse::new(tokio_stream::wrappers::ReceiverStream::new(rx))
        .keep_alive(KeepAlive::default())
        .into_response()
}

#[derive(serde::Deserialize)]
pub struct Take {
    lane: String,
    /// The watch stream asking: the lease is that stream's, and ends with it.
    stream: u64,
}

/// `POST /api/browser/drive/take`: the person takes the lane's browser. From then the agent's
/// browser calls are refused, until [`give`], the stream ending, or five quiet minutes.
pub async fn take(axum::Json(take): axum::Json<Take>) -> Response {
    // no-blocking: a map in memory.
    use axum::http::StatusCode;
    if bindings::get(&take.lane).is_none() {
        return (StatusCode::CONFLICT, "No page is open in this lane.").into_response();
    }
    if !watching(take.stream, &take.lane) {
        return (
            StatusCode::CONFLICT,
            "The browser view was closed. Open it again, then take control.",
        )
            .into_response();
    }
    claim(&take.lane, take.stream);
    crate::events::emit(
        "browser.driver",
        None,
        serde_json::json!({ "lane": take.lane, "driving": true }),
    );
    axum::Json(serde_json::json!({ "ok": true })).into_response()
}

/// Gives the lane's browser to `stream`, from whoever held it. The newest screen wins rather than
/// the first: a phone that moves from Wi-Fi to 5G comes back on a new stream while its old one
/// can stay open on the computer for as long as nothing fails to write to it, and refusing the
/// new one left the person watching their own stale lease ("Another screen is driving") with no
/// control, and the agent refused its browser, for good. Every screen that can ask is the
/// person's own paired device.
fn claim(lane: &str, stream: u64) {
    let binding = bindings::id(lane);
    drivers().locked().insert(
        lane.to_string(),
        Driver {
            binding,
            stream,
            last: std::time::Instant::now(),
        },
    );
}

#[derive(serde::Deserialize)]
pub struct Give {
    lane: String,
    stream: Option<u64>,
}

/// `POST /api/browser/drive/release`: the browser goes back to the agent. The phone's Hand
/// back, and the computer taking it back.
pub async fn give(axum::Json(give): axum::Json<Give>) -> axum::Json<serde_json::Value> {
    // no-blocking: a map in memory.
    axum::Json(serde_json::json!({ "ok": release(&give.lane, give.stream) }))
}

/// One thing the person did on the phone. No `Debug`: what is typed is never formatted into
/// a log line by accident.
#[derive(serde::Deserialize)]
pub struct Input {
    lane: String,
    stream: u64,
    /// A tap, as fractions of the picture: it is the same fraction of the page.
    #[serde(default)]
    tap: Option<(f64, f64)>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    key: Option<String>,
}

/// The keys the phone's row can press, and what each is to the browser.
fn key_op(key: &str) -> Option<Op> {
    let named = |key: &str| Op::Key { key: key.into() };
    let scroll = |direction: &str| Op::Scroll {
        direction: direction.into(),
    };
    Some(match key {
        "enter" => named("Enter"),
        "tab" => named("Tab"),
        "backspace" => named("Backspace"),
        "page-up" => scroll("up"),
        "page-down" => scroll("down"),
        _ => return None,
    })
}

/// Inspect field type only. An opaque frame may contain a password, so mask it by default.
const FOCUS: &str = "let now = document.activeElement; \
    while(now?.shadowRoot?.activeElement) now = now.shadowRoot.activeElement; \
    if (!now || now === document.body || now.disabled || now.readOnly) return 'none'; \
    if (now.tagName === 'IFRAME' || now.type === 'password') return 'password'; \
    return (now.tagName === 'INPUT' || now.tagName === 'TEXTAREA' || now.isContentEditable) ? 'text' : 'none';";

/// Tap once. Leave focus where a button moved it, including in a new sign-in dialog.
fn tap_script(x: f64, y: f64) -> String {
    format!(
        "(() => {{ const el = document.elementFromPoint(innerWidth * {x}, innerHeight * {y}); if (!el) return 'none'; \
         const at = {{ bubbles: true, cancelable: true, view: window, clientX: innerWidth * {x}, clientY: innerHeight * {y} }}; \
         if (el.focus) el.focus(); \
         for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(kind, at)); \
         {FOCUS} }})()"
    )
}

/// A page's own script cannot send arbitrary text back in a focus response.
fn focused(output: super::Output) -> serde_json::Value {
    let kind = output.data.as_ref().and_then(|d| d["value"].as_str());
    let field = match kind {
        Some("password") => "password",
        Some("text") => "text",
        _ => "none",
    };
    serde_json::json!({ "ok": true, "focused": field })
}

/// `POST /api/browser/drive/input`: a tap, typed text or a key, from the phone that holds the
/// lane's browser. Answers with the kind of field that has focus after a tap (`none`, `text`
/// or `password`), so the phone can hide what is typed into a password field.
pub async fn input(
    State(state): State<Arc<AppState>>,
    axum::Json(input): axum::Json<Input>,
) -> Response {
    // no-blocking: a map in memory, and the action is the browser's.
    use axum::http::StatusCode;
    if !driven(&input.lane) {
        return (StatusCode::CONFLICT, "Take control of this page again.").into_response();
    }
    {
        let mut held = drivers().locked();
        match held.get_mut(&input.lane) {
            Some(driver) if driver.stream == input.stream => {
                driver.last = std::time::Instant::now()
            }
            _ => {
                return (
                    StatusCode::CONFLICT,
                    "You are not driving this browser. Take control first.",
                )
                    .into_response();
            }
        }
    }
    let done = if let Some((x, y)) = input.tap {
        if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
            return (StatusCode::BAD_REQUEST, "Not a place on the page.").into_response();
        }
        let op = Op::Eval {
            expression: tap_script(x, y),
            frame: None,
        };
        act(&state, &input, op).await.map(focused)
    } else if let Some(key) = input.key.as_deref() {
        let Some(op) = key_op(key) else {
            return (StatusCode::BAD_REQUEST, "Not a key.").into_response();
        };
        match act(&state, &input, op).await {
            Ok(_) if key == "tab" => {
                let read = Op::Eval {
                    expression: format!("(() => {{ {FOCUS} }})()"),
                    frame: None,
                };
                act(&state, &input, read).await.map(focused)
            }
            result => result.map(|_| serde_json::json!({ "ok": true })),
        }
    } else if let Some(text) = input.text {
        if text.is_empty() || text.len() > TEXT_CAP {
            return (
                StatusCode::BAD_REQUEST,
                "Nothing to type, or too much at once.",
            )
                .into_response();
        }
        typed(&state, &input.lane, input.stream, &text)
            .await
            .map(|()| serde_json::json!({ "ok": true }))
    } else {
        return (StatusCode::BAD_REQUEST, "Nothing to do.").into_response();
    };
    match done {
        Ok(reply) => axum::Json(reply).into_response(),
        // Why it could not be done, as the browser said it. Never the text that was typed.
        Err(why) => (StatusCode::BAD_GATEWAY, why).into_response(),
    }
}

/// Type `text` into the page's focused field, one key at a time: what the person typed reaches
/// the page as key presses and is never written into a script or an event.
async fn typed(state: &AppState, lane: &str, stream: u64, text: &str) -> Result<(), String> {
    const NO_PAGE: &str = "No page is open in this lane.";
    let bound = bindings::get(lane).ok_or(NO_PAGE)?;
    if preference::resolve(&state.repo(), lane)?.ok_or(NO_PAGE)? != preference::Backend::LocalOya {
        // Inside Keel a typed character would travel on the event every window and phone reads.
        // Until it has a private way there, it is not sent at all.
        return Err("Typing from the phone works in lanes that browse in Oya Browser, for now. Taps and keys work here.".into());
    }
    let keys = text
        .chars()
        .map(|ch| {
            if ch == ' ' {
                "Space".to_string()
            } else {
                ch.to_string()
            }
        })
        .collect();
    bindings::local_keys(bound, stream, keys).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Focus reports say just what keyboard to show, even if the browser returns other data.
    #[test]
    fn focus_reports_whitelist_field_kinds() {
        for (value, expected) in [
            ("text", "text"),
            ("password", "password"),
            ("unexpected", "none"),
        ] {
            let output = super::super::Output {
                data: Some(serde_json::json!({"value":value})),
                ..Default::default()
            };
            assert_eq!(
                focused(output),
                serde_json::json!({"ok":true,"focused":expected})
            );
        }
        assert!(!FOCUS.contains(".value"));
    }

    /// A delayed keyboard request must fail before entering a newly selected browser.
    #[tokio::test]
    async fn stale_phone_cannot_type_or_release_a_new_lease() {
        let root = tempfile::tempdir().unwrap();
        let project = camino::Utf8Path::from_path(root.path()).unwrap();
        let lane = "switched-mobile-browser";
        bindings::prepare(project, lane, "codex", "session", false).unwrap();
        let binding = bindings::get(lane).unwrap();
        streams().locked().insert(2001, lane.into());
        streams().locked().insert(2002, lane.into());
        claim(lane, 2001);
        assert!(controls(&binding, 2001));
        let tab = binding.page.lock().await;
        let call = tokio::spawn(bindings::local_keys(
            binding.clone(),
            2001,
            vec!["a".into()],
        ));
        tokio::task::yield_now().await;
        claim(lane, 2002);
        drop(tab);
        assert!(call.await.unwrap().unwrap_err().contains("Take control"));
        let result = give(axum::Json(Give {
            lane: lane.into(),
            stream: Some(2001),
        }))
        .await;
        assert_eq!(result.0["ok"], false);
        assert!(controls(&binding, 2002));
        bindings::release(lane, Some(&binding.id));
        assert!(!controls(&binding, 2002));
        streams().locked().remove(&2001);
        streams().locked().remove(&2002);
        drivers().locked().remove(lane);
    }

    /// A key is one of the row's, never a name of the phone's choosing.
    #[test]
    fn only_the_rows_keys_are_keys() {
        assert_eq!(
            key_op("enter"),
            Some(Op::Key {
                key: "Enter".into()
            })
        );
        assert_eq!(
            key_op("page-down"),
            Some(Op::Scroll {
                direction: "down".into()
            })
        );
        assert!(key_op("F12").is_none() && key_op("").is_none());
    }

    /// A tap is two numbers in a script, and says what kind of field took focus.
    #[test]
    fn a_tap_carries_its_place_and_nothing_else() {
        let script = tap_script(0.5, 0.25);
        assert!(script.contains("innerWidth * 0.5") && script.contains("innerHeight * 0.25"));
        assert!(script.contains("'password'"));
    }

    /// A lease whose stream is gone is not a lease: the agent's next call gives the lane back,
    /// so a take that raced a dropped connection cannot hold a browser forever.
    #[test]
    fn a_lease_without_its_stream_frees_itself() {
        drivers().locked().insert(
            "orphaned-lane".into(),
            Driver {
                binding: None,
                stream: 991,
                last: std::time::Instant::now(),
            },
        );
        assert!(!driven("orphaned-lane"), "no such stream is open");
        assert!(!drivers().locked().contains_key("orphaned-lane"));
        // With its stream open on that lane, it holds; on another lane's stream, it does not.
        streams().locked().insert(992, "held-lane".into());
        let lease = |lane: &str| {
            drivers().locked().insert(
                lane.into(),
                Driver {
                    binding: None,
                    stream: 992,
                    last: std::time::Instant::now(),
                },
            );
        };
        lease("held-lane");
        assert!(driven("held-lane"));
        lease("other-lane");
        assert!(!driven("other-lane"));
        drivers().locked().remove("held-lane");
        streams().locked().remove(&992);
    }

    /// One driver at a time, and a lease is only its own stream's to give up.
    #[test]
    fn a_lease_is_its_own_streams() {
        drivers().locked().insert(
            "leased-lane".into(),
            Driver {
                binding: None,
                stream: 7,
                last: std::time::Instant::now(),
            },
        );
        streams().locked().insert(7, "leased-lane".into());
        assert!(driven("leased-lane"));
        assert!(!driven("another-lane"));
        // Another stream ending does not free it; its own does, and so does a plain release.
        let held = drivers().locked();
        let lease = held.get("leased-lane").unwrap();
        assert!(!lease.is(Some(8)));
        assert!(lease.is(Some(7)) && lease.is(None));
        drop(held);
        streams().locked().remove(&7);
        drivers().locked().remove("leased-lane");
    }

    /// A phone that changed networks comes back on a new stream while its old one is still
    /// open: the new one takes the browser, and the old one no longer holds it.
    #[test]
    fn the_newest_screen_takes_the_browser_from_a_stale_one() {
        streams().locked().insert(61, "moved-lane".into());
        streams().locked().insert(62, "moved-lane".into());
        claim("moved-lane", 61);
        claim("moved-lane", 62);
        let held = drivers().locked();
        let lease = held.get("moved-lane").unwrap();
        assert!(lease.is(Some(62)) && !lease.is(Some(61)));
        drop(held);
        // The old stream ending gives back nothing it no longer holds.
        assert!(!release("moved-lane", Some(61)));
        assert!(driven("moved-lane"));
        streams().locked().remove(&61);
        streams().locked().remove(&62);
        drivers().locked().remove("moved-lane");
    }

    /// The agent's call checks the lease before it waits for the tab; a lease granted during
    /// that wait must still stop it, or it types into the page the person just took.
    #[tokio::test]
    async fn a_lease_taken_while_the_agent_waits_still_stops_it() {
        let lane = "raced-lane";
        let binding = std::sync::Arc::new(bindings::Binding {
            id: "b".into(),
            lane: lane.into(),
            session: Default::default(),
            project: "/nowhere".into(),
            provider: "codex".into(),
            page: Default::default(),
            references: Default::default(),
        });
        let tab = binding.page.lock().await;
        let call = tokio::spawn(bindings::agent(binding.clone(), Op::Read));
        tokio::task::yield_now().await;
        streams().locked().insert(55, lane.into());
        drivers().locked().insert(
            lane.into(),
            Driver {
                binding: None,
                stream: 55,
                last: std::time::Instant::now(),
            },
        );
        drop(tab);
        assert_eq!(call.await.unwrap().unwrap_err(), DRIVEN);
        drivers().locked().remove(lane);
        streams().locked().remove(&55);
    }
}
