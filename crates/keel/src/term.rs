//! A real terminal.
//!
//! Not a command runner: a PTY running the user's own shell. Anything less fails the moment you
//! need an interactive prompt, a pager, colour, or a long-running process — which is most of what a
//! terminal is for.
//!
//! The socket is bidirectional and byte-oriented. Terminal output is not line-structured, and
//! buffering it into lines would break every progress bar and prompt.

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::{IntoResponse, Response};
use portable_pty::{CommandBuilder, NativePtySystem, PtySize, PtySystem};
use std::sync::Arc;

mod process;
mod submit;

/// Text control on the owning socket only. Older daemons ignore this as an invalid resize.
const CLOSE_AGENT: &str = "\0close,agent";

/// The shell to run. Honour the user's own, since their prompt, aliases and PATH live there.
#[cfg(unix)]
fn shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
}

/// When the lane's agent is not installed, install it in this terminal — where the person watches
/// it happen — and then start it as it would have started. "Could not start it: is it installed?"
/// left them to go and find the installer themselves. Through `install::run`, the one place that
/// knows each agent's installer per OS, so Windows gets the same path. `false` means the install
/// failed and the terminal already says why; the agent is not started.
fn install_first(
    program: &std::ffi::OsStr,
    out: &tokio::sync::mpsc::Sender<Out>,
    owner: &process::Process,
) -> bool {
    let Some(name) = program.to_str() else {
        return true;
    };
    crate::install::needed(name)
        .into_iter()
        .all(|needed| !owner.closed() && install_one(needed, out, owner))
        && !owner.closed()
}

/// One program from [`install_first`], said in the terminal as it happens.
fn install_one(name: &str, out: &tokio::sync::mpsc::Sender<Out>, owner: &process::Process) -> bool {
    let Some(installer) = crate::install::missing(name) else {
        return true;
    };
    let say = |text: &str| {
        let _ = out.blocking_send(Out::Bytes(format!("{text}\r\n").into_bytes()));
    };
    say(&format!(
        "Installing {}. This lane needs it, and starts when it is ready.\r\n",
        installer.who
    ));
    match crate::install::run(name, say, || out.is_closed() || owner.closed()) {
        Ok(()) => true,
        Err(_) if owner.closed() => false,
        Err(why) => {
            say(&format!(
                "\r\nCouldn't install {}: {why}. Close this tab and open the lane again to retry.",
                installer.who
            ));
            false
        }
    }
}

/// `%COMSPEC%`, the shell Windows itself says is the command shell.
#[cfg(windows)]
fn shell() -> String {
    std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())
}

#[derive(serde::Deserialize)]
pub struct TermQuery {
    /// `claude`, `codex` or `antigravity` to run the agent itself; absent for the person's shell.
    agent: Option<String>,
    /// The conversation: one Keel chose for a new session, or one to resume.
    session: Option<String>,
    #[serde(default)]
    resume: bool,
    lane: Option<String>,
    /// The person chose "Take over here": resume even though another process has it open.
    #[serde(default)]
    takeover: bool,
    /// The terminal's colours, `light` or `dark`: Claude Code is started in the matching theme,
    /// because it paints for its own theme and never asks the terminal (Codex and agy do).
    theme: Option<String>,
    /// The size the page measured before connecting. A shell started at another size draws its
    /// first prompt for that screen: started at 24 rows in a 9-row panel, the prompt landed at
    /// the bottom of the panel with empty rows above it on every new tab.
    cols: Option<u16>,
    rows: Option<u16>,
}

/// What a terminal starts at when the page did not say: the classic 80×24.
const DEFAULT_SIZE: (u16, u16) = (80, 24);
/// The smallest and largest grid accepted from a page; anything outside is not a measurement.
const SMALLEST: u16 = 2;
const LARGEST: u16 = 1000;

/// The starting size, from what the page measured where it is plausible.
fn starting_size(cols: Option<u16>, rows: Option<u16>) -> (u16, u16) {
    let fits = |n: u16| (SMALLEST..=LARGEST).contains(&n);
    match (cols, rows) {
        (Some(c), Some(r)) if fits(c) && fits(r) => (c, r),
        _ => DEFAULT_SIZE,
    }
}

/// The close code that says "this conversation is open in another process": the page shows
/// that it is following it there, rather than an agent that exited. Private range (4000–4999).
pub const ELSEWHERE: u16 = 4001;

/// What the PTY runs.
enum Launch {
    Shell,
    Agent {
        agent: String,
        repo: camino::Utf8PathBuf,
        port: u16,
        session: String,
        resume: bool,
        lane: Option<String>,
        theme: Option<String>,
    },
}

/// A session id goes on a command line: a UUID's characters and nothing else for Claude, Codex
/// and Antigravity; for OpenCode either its native `ses_<alnum>` shape or the UUID Keel assigns a
/// new lane before the CLI confirms the real id, so it can never be read as a flag.
pub(crate) fn plausible_session(agent: &str, id: &str) -> bool {
    // At least one hex digit, and not starting with a dash: `-` alone, or `--x`, is a flag.
    let preassigned = id.len() >= 8
        && id.len() <= 64
        && !id.starts_with('-')
        && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if agent == "opencode" {
        return preassigned || keel_workspace::opencode::is_session_id(id);
    }
    preassigned
}

pub async fn ws(
    ws: WebSocketUpgrade,
    axum::extract::State(state): axum::extract::State<std::sync::Arc<crate::serve::AppState>>,
    crate::serve::Checkout(checkout): crate::serve::Checkout,
    axum::extract::Query(q): axum::extract::Query<TermQuery>,
) -> Response {
    // no-blocking: a WebSocket upgrade; the PTY runs in its own task and threads.
    let size = starting_size(q.cols, q.rows);
    let launch = match (q.agent, q.session) {
        (Some(agent), Some(session)) if plausible_session(&agent, &session) => Launch::Agent {
            agent,
            repo: state.repo(),
            port: state.port(),
            session,
            resume: q.resume,
            lane: q.lane.filter(|l| !l.is_empty()),
            theme: q.theme,
        },
        (Some(_), _) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "an agent terminal needs a session id",
            )
                .into_response();
        }
        _ => Launch::Shell,
    };
    // A conversation another `claude` has open is two processes appending to one transcript,
    // whether this one resumes it or names it as new. Every way a lane starts passes here —
    // opened from History, restored at launch, started again — so this is where it is refused,
    // not in whichever of them remembered to ask.
    let elsewhere = match &launch {
        Launch::Agent { agent, session, .. } if agent == "claude" && !q.takeover => {
            Some(session.clone())
        }
        _ => None,
    };
    let lane = match &launch {
        Launch::Agent { lane, .. } => lane.clone(),
        Launch::Shell => None,
    };
    // The desktop app offers `keel` beside its token (`pair::app_token`); a browser closes a
    // socket whose server picked none of the protocols it offered.
    ws.protocols(["keel"])
        .on_upgrade(move |mut socket| async move {
            if let Some(id) = elsewhere {
                let open = tokio::task::spawn_blocking(move || {
                    keel_workspace::claude_home()
                        .is_some_and(|home| keel_workspace::status(&home, &id).is_some())
                })
                .await
                .unwrap_or(false);
                if open {
                    let _ = socket
                        .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                            code: ELSEWHERE,
                            reason: "open in another process".into(),
                        })))
                        .await;
                    return;
                }
            }
            session(socket, checkout.to_string(), launch, size, lane).await
        })
}

/// What the browser can ask the pty to do.
enum Cmd {
    Input(Vec<u8>),
    Submit(submit::Submission),
    Resize(u16, u16),
}

/// The most of a terminal's output kept for a second screen: one relay window. A screen that
/// connects late is sent this much and then follows; it is memory, and it goes with the socket.
const RING: usize = 256 * 1024;
/// The most one `out` event carries, so that as base64 it is one relay frame.
const CHUNK: usize = 24 * 1024;
/// How often a watcher is sent what was written: a TUI repaints many times a second, and a
/// phone on a mobile network should be sent the result rather than every step of it. One
/// screen frame: at 50 ms every redraw of a scroll reached the phone up to 50 ms late, at
/// twenty frames a second, and a swipe lagged behind the finger.
const COALESCE: std::time::Duration = std::time::Duration::from_millis(16);
/// How long a watcher that was up to date waits after the terminal writes again: long enough
/// to take a keystroke's echo whole, short enough that typing does not feel late. The 50 ms
/// above was paid on every key, and a person typing felt each one.
const ECHO: std::time::Duration = std::time::Duration::from_millis(4);
/// A peer that no longer reads the socket must not hold the terminal open.
const CLOSE_ACK_LIMIT: std::time::Duration = std::time::Duration::from_millis(200);

/// What a lane's terminal has written lately, for a second screen to watch.
///
/// A ring of bytes with the absolute offset of its first one, so each watcher is only a
/// cursor: a slow one is sent less often and never queued for, and one that fell behind the
/// ring is told to start over from what is left.
struct Recent {
    ring: std::collections::VecDeque<u8>,
    /// How many bytes were written before `ring[0]`.
    start: u64,
    /// The window's own grid: what the terminal is sized to when no phone has it open.
    desk: (u16, u16),
    /// A phone's grid, while one has the terminal open: the terminal is sized to it, as a
    /// terminal shared by two screens is sized to the smaller, and given back when it leaves.
    phone: Option<(u16, u16)>,
    /// The terminal's input, for resizing it; gone once it has ended, so this never keeps a
    /// closed terminal's program alive.
    input: Option<std::sync::mpsc::Sender<Cmd>>,
    /// Installation and setup can print lines before there is a child to receive input.
    started: bool,
    ended: bool,
    /// The modes set by output that has left the ring.
    modes: Modes,
}

/// The most private modes remembered: a terminal program uses a handful.
const MOST_MODES: usize = 64;
/// The longest parameter list read in one mode sequence; anything longer is not one.
const MOST_PARAMS: usize = 32;

/// The DEC private modes (`ESC [ ? n h` / `l`) a terminal's dropped output left set.
///
/// A full-screen program says "alternate screen, report the mouse" once, when it starts, and
/// then repaints. Its repaints pushed that out of the ring within minutes, so a phone that
/// opened the terminal later drew Claude Code on the normal screen with the mouse off, and a
/// swipe scrolled nothing. What leaves the ring is read here, and a screen that starts from the
/// ring's first byte is told these first.
#[derive(Default)]
struct Modes {
    set: std::collections::BTreeMap<u16, bool>,
    /// Where the reader is: 0 text, 1 after ESC, 2 after `ESC [`, 3 inside `ESC [ ?`.
    at: u8,
    params: Vec<u8>,
}

impl Modes {
    fn read(&mut self, byte: u8) {
        self.at = match (self.at, byte) {
            (_, 0x1b) => 1,
            (1, b'[') => 2,
            (2, b'?') => {
                self.params.clear();
                3
            }
            (3, b'0'..=b'9' | b';') if self.params.len() < MOST_PARAMS => {
                self.params.push(byte);
                3
            }
            (3, b'h' | b'l') => {
                self.apply(byte == b'h');
                0
            }
            _ => 0,
        };
    }

    fn apply(&mut self, on: bool) {
        let params = String::from_utf8_lossy(&self.params).into_owned();
        for mode in params.split(';').filter_map(|n| n.parse::<u16>().ok()) {
            if self.set.len() < MOST_MODES || self.set.contains_key(&mode) {
                self.set.insert(mode, on);
            }
        }
    }

    /// The sequences that put a fresh terminal in these modes.
    fn preamble(&self) -> Vec<u8> {
        let mut out = String::new();
        for (mode, on) in &self.set {
            let end = if *on { 'h' } else { 'l' };
            out.push_str(&format!("\x1b[?{mode}{end}"));
        }
        out.into_bytes()
    }
}

impl Recent {
    /// The grid the terminal is drawn at now.
    fn size(&self) -> (u16, u16) {
        self.phone.unwrap_or(self.desk)
    }

    /// Size the terminal to `phone`, or back to the window's own.
    fn fit(&mut self, phone: Option<(u16, u16)>) {
        self.phone = phone;
        let (cols, rows) = self.size();
        if let Some(input) = &self.input {
            let _ = input.send(Cmd::Resize(cols, rows));
        }
    }
}

/// One lane's terminal as a second screen sees it. `changed` wakes its watchers.
struct Screen {
    recent: std::sync::Mutex<Recent>,
    changed: tokio::sync::watch::Sender<u64>,
}

/// What a watcher is sent on one wake.
#[derive(Debug, Default, PartialEq)]
struct Step {
    /// The watcher's place was dropped from the ring: clear, then draw what follows.
    reset: bool,
    bytes: Vec<u8>,
    size: (u16, u16),
    /// High-water mark at the time the bytes were read, even if output never pauses.
    end: u64,
    ended: bool,
}

impl Screen {
    #[cfg(test)]
    fn new(size: (u16, u16)) -> Self {
        let screen = Self::over(size, None);
        screen.started();
        screen
    }

    fn over(size: (u16, u16), input: Option<std::sync::mpsc::Sender<Cmd>>) -> Self {
        Screen {
            recent: std::sync::Mutex::new(Recent {
                ring: std::collections::VecDeque::new(),
                start: 0,
                desk: size,
                phone: None,
                input,
                started: false,
                ended: false,
                modes: Modes::default(),
            }),
            changed: tokio::sync::watch::channel(0).0,
        }
    }

    fn change(&self, with: impl FnOnce(&mut Recent)) {
        use crate::lock::Locked;
        with(&mut self.recent.locked());
        self.changed.send_modify(|version| *version += 1);
    }

    /// This signal is sent before the first PTY bytes, after both the child and writer exist.
    fn started(&self) {
        self.change(|recent| recent.started = true);
    }

    /// Only child output is replayed to a phone. Installer diagnostics stay in the desktop.
    fn push(&self, bytes: &[u8]) {
        self.change(|recent| {
            if !recent.started {
                return;
            }
            recent.ring.extend(bytes);
            let over = recent.ring.len().saturating_sub(RING);
            for byte in recent.ring.drain(..over) {
                recent.modes.read(byte);
            }
            recent.start += over as u64;
        });
    }

    /// The next of it for a watcher at `cursor`, and where that leaves the cursor.
    fn after(&self, cursor: Option<u64>) -> (Step, u64) {
        use crate::lock::Locked;
        let recent = self.recent.locked();
        let end = recent.start + recent.ring.len() as u64;
        // A first read starts at the oldest kept; so does a watcher the ring has passed.
        let reset = cursor.is_some_and(|at| at < recent.start);
        let from = cursor.filter(|_| !reset).unwrap_or(recent.start);
        let skip = (from - recent.start) as usize;
        // Starting from the ring's first byte: the modes set before it go first.
        let mut bytes = if cursor.is_none() || reset {
            recent.modes.preamble()
        } else {
            Vec::new()
        };
        let room = CHUNK - bytes.len();
        let kept = bytes.len();
        bytes.extend(recent.ring.iter().skip(skip).take(room));
        let next = from + (bytes.len() - kept) as u64;
        let step = Step {
            reset,
            bytes,
            size: recent.size(),
            end,
            // Only once everything written has been sent: the last output is not cut off.
            ended: recent.ended && next == end,
        };
        (step, next)
    }
}

/// A lane's input and mirror share a socket ID so an older exit cannot remove its replacement.
type Screens = std::collections::HashMap<String, (u64, Arc<Screen>)>;

fn screens() -> &'static std::sync::Mutex<Screens> {
    static SCREENS: std::sync::OnceLock<std::sync::Mutex<Screens>> = std::sync::OnceLock::new();
    SCREENS.get_or_init(Default::default)
}

/// One terminal's place in [`screens`], for as long as its socket is open.
struct Typist {
    lane: String,
    id: u64,
    screen: Arc<Screen>,
}

impl Typist {
    #[cfg(test)]
    fn hold(lane: String, input: std::sync::mpsc::Sender<Cmd>) -> Self {
        let held = Self::hold_sized(lane, input, DEFAULT_SIZE);
        held.screen.started();
        held
    }

    fn hold_sized(lane: String, input: std::sync::mpsc::Sender<Cmd>, size: (u16, u16)) -> Self {
        use crate::lock::Locked;
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let screen = Arc::new(Screen::over(size, Some(input)));
        // A newer terminal for the lane takes its place; the older one's watchers are told it ended.
        if let Some((_, old)) = screens()
            .locked()
            .insert(lane.clone(), (id, screen.clone()))
        {
            old.change(|recent| (recent.ended, recent.input) = (true, None));
        }
        Typist { lane, id, screen }
    }
}

impl Drop for Typist {
    fn drop(&mut self) {
        use crate::lock::Locked;
        let mut screens = screens().locked();
        if screens
            .get(&self.lane)
            .is_some_and(|(id, _)| *id == self.id)
        {
            screens.remove(&self.lane);
        }
        drop(screens);
        // Every way a terminal goes (its program exits, its window closes) passes here, so a
        // watcher is never left waiting on one that is gone.
        self.screen
            .change(|recent| (recent.ended, recent.input) = (true, None));
    }
}

/// The most a message typed from a phone may be: a prompt, not a file.
const MAX_TYPED: usize = 64 * 1024;

#[derive(serde::Deserialize)]
pub struct Typed {
    lane: String,
    #[serde(default)]
    text: String,
    /// Files uploaded through `/api/attach`, named to the agent the way a chat turn names them.
    #[serde(default)]
    attachments: Vec<crate::agent::Attachment>,
    /// `interrupt` in place of words: the Esc that stops what the agent is doing.
    #[serde(default)]
    key: Option<String>,
    /// Keystrokes exactly as a keyboard sent them, with no Enter added: a phone typing into the
    /// live terminal. A paired phone can already open a terminal of its own (`/api/term/ws`),
    /// so this reaches nothing new.
    #[serde(default)]
    raw: Option<String>,
    /// The phone's grid: the terminal is sized to it for as long as the phone watches.
    #[serde(default)]
    resize: Option<Grid>,
}

#[derive(serde::Deserialize, Clone, Copy)]
struct Grid {
    cols: u16,
    rows: u16,
}

/// The most keystrokes one call carries: a burst of typing, or a paste from the phone.
const MAX_RAW: usize = 16 * 1024;

/// The bytes of a named key, as a terminal sends them. A phone names keys and never sends bytes
/// of its own choosing here: what can be pressed is this table.
fn key_bytes(key: &str) -> Option<Vec<u8>> {
    let fixed: &[u8] = match key {
        // What every agent's TUI takes as "stop what you are doing".
        "interrupt" | "esc" => b"\x1b",
        "tab" => b"\t",
        "enter" => b"\r",
        "up" => b"\x1b[A",
        "down" => b"\x1b[B",
        "right" => b"\x1b[C",
        "left" => b"\x1b[D",
        _ => {
            let letter = key.strip_prefix("ctrl-")?;
            let &[byte] = letter.as_bytes() else {
                return None;
            };
            // Ctrl with a letter is that letter's low five bits: ^C is 3.
            return byte.is_ascii_lowercase().then(|| vec![byte & 0x1f]);
        }
    };
    Some(fixed.to_vec())
}

/// A desktop socket can still be installing the agent. Never acknowledge input in that state.
fn phone_screen(lane: &str) -> Option<Arc<Screen>> {
    use crate::lock::Locked;
    let screen = screens().locked().get(lane)?.1.clone();
    let started = screen.recent.locked().started;
    started.then_some(screen)
}

fn phone_input(lane: &str) -> Option<std::sync::mpsc::Sender<Cmd>> {
    use crate::lock::Locked;
    phone_screen(lane)?.recent.locked().input.clone()
}

/// Only a started child can accept a second display. A busy turn alone is not a terminal.
pub(crate) fn attached(lane: &str) -> bool {
    phone_screen(lane).is_some()
}

#[derive(serde::Deserialize)]
pub struct Watched {
    lane: String,
}

/// `GET /api/term/watch?lane=`: what the lane's agent terminal is showing, as it is written.
///
/// How a second screen sees a terminal lane live. `size` says the grid the bytes were written
/// for, `out` carries them (base64), `reset` means clear first, and `ended` closes the stream
/// when the terminal has gone. Refused, like `send`, when no terminal is open for the lane.
pub async fn watch(axum::extract::Query(q): axum::extract::Query<Watched>) -> Response {
    // no-blocking: copies from a ring in memory.
    use axum::response::sse::{Event, KeepAlive, Sse};
    use base64::Engine;
    let Some(screen) = phone_screen(&q.lane) else {
        return (axum::http::StatusCode::CONFLICT, NO_TERMINAL).into_response();
    };
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, std::convert::Infallible>>(8);
    tokio::spawn(async move {
        // However this watcher goes, the terminal gets the window's size back.
        let _back = Unfit(screen.clone());
        let mut changed = screen.changed.subscribe();
        let (mut cursor, mut size) = (None, None);
        let mut replay = None;
        loop {
            let (step, next) = screen.after(cursor);
            if cursor.is_none() || step.reset {
                replay = Some(step.end);
            }
            let mut events = Vec::new();
            if size != Some(step.size) {
                size = Some(step.size);
                let grid = serde_json::json!({ "cols": step.size.0, "rows": step.size.1, "replay": cursor.is_none() });
                events.push(Event::default().event("size").data(grid.to_string()));
            }
            if step.reset {
                events.push(Event::default().event("reset").data(r#"{"replay":true}"#));
            }
            if !step.bytes.is_empty() {
                let text = base64::engine::general_purpose::STANDARD.encode(&step.bytes);
                events.push(Event::default().event("out").data(text));
            }
            if replay.is_some_and(|end| next >= end) {
                replay = None;
                events.push(Event::default().event("caught-up").data("{}"));
            }
            if step.ended {
                events.push(Event::default().event("ended").data("{}"));
            }
            for event in events {
                if tx.send(Ok(event)).await.is_err() {
                    return;
                }
            }
            if step.ended {
                return;
            }
            let caught_up = cursor == Some(next);
            cursor = Some(next);
            // More is already waiting when a full chunk came back: send it before sleeping.
            if caught_up {
                // Waits for output or for the phone to go, whichever is first: left waiting on
                // output alone, a watcher of a quiet terminal outlived the phone that opened it.
                tokio::select! {
                    woke = changed.changed() => if woke.is_err() { return },
                    () = tx.closed() => return,
                }
                // Quiet until now: this is a keystroke's echo or the start of a reply. Sent
                // almost at once.
                tokio::time::sleep(ECHO).await;
            } else if replay.is_none() {
                // Output is streaming: paced, so a repaint storm is sent as its result.
                tokio::time::sleep(COALESCE).await;
            }
        }
    });
    Sse::new(tokio_stream::wrappers::ReceiverStream::new(rx))
        .keep_alive(KeepAlive::default())
        .into_response()
}

/// Gives a terminal back to the window's size when the phone watching it goes.
struct Unfit(Arc<Screen>);

impl Drop for Unfit {
    fn drop(&mut self) {
        self.0.change(|recent| {
            if recent.phone.is_some() {
                recent.fit(None);
            }
        });
    }
}

/// What a second screen is told when the lane has no terminal open on the computer.
const NO_TERMINAL: &str =
    "This lane's terminal isn't open on the computer. Open it there, then send again.";

/// Preserve the single-line transcript format that identifies a phone photo by its paths.
fn with_files(text: &str, attachments: &[crate::agent::Attachment]) -> String {
    let named = typeable(&crate::agent::with_attachments(
        text.to_string(),
        attachments,
    ));
    let text = typeable(text);
    let text = text.as_str();
    if text.contains('\n') {
        return named;
    }
    named
        .split('\n')
        .filter(|line| !line.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Words as a keyboard could type them: no escape and no control character but a newline or a
/// tab. Words are typed inside a paste, and an escape in them could end the paste early and
/// have what follows read as keys; keys are pressed by name (`key_bytes`), never smuggled in text.
fn typeable(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}

/// `POST /api/term/send`: type `text` into the lane's agent terminal and press Enter.
///
/// What a phone does to talk to a terminal lane. It writes to the PTY the window already runs,
/// rather than starting a turn of its own, so the terminal stays the one place the conversation
/// happens and the window shows the words arriving as if typed. Refused when no terminal is
/// open for the lane, which the phone says rather than sending into nothing.
pub async fn send(axum::Json(typed): axum::Json<Typed>) -> Response {
    // no-blocking: hands bytes to the PTY's own thread over a channel.
    use axum::http::StatusCode;
    if let Some(grid) = typed.resize {
        let fits = |n: u16| (SMALLEST..=LARGEST).contains(&n);
        let screen = phone_screen(&typed.lane);
        return match screen {
            Some(screen) if fits(grid.cols) && fits(grid.rows) => {
                screen.change(|recent| recent.fit(Some((grid.cols, grid.rows))));
                axum::Json(serde_json::json!({ "ok": true })).into_response()
            }
            Some(_) => (StatusCode::BAD_REQUEST, "Not a size.").into_response(),
            None => (StatusCode::CONFLICT, NO_TERMINAL).into_response(),
        };
    }
    if let Some(raw) = typed.raw.as_deref() {
        if raw.is_empty() || raw.len() > MAX_RAW {
            return (
                StatusCode::BAD_REQUEST,
                "Nothing to type, or too much at once.",
            )
                .into_response();
        }
        let input = phone_input(&typed.lane);
        return match input {
            Some(input) => {
                let sent = match wheel_steps(raw) {
                    Some(steps) => send_spaced(&input, steps).await,
                    None => input.send(Cmd::Input(raw.as_bytes().to_vec())).is_ok(),
                };
                axum::Json(serde_json::json!({ "ok": sent })).into_response()
            }
            None => (StatusCode::CONFLICT, NO_TERMINAL).into_response(),
        };
    }
    let key = match typed.key.as_deref().map(key_bytes) {
        Some(None) => return (StatusCode::BAD_REQUEST, "Not a key.").into_response(),
        Some(Some(bytes)) => Some(bytes),
        None => None,
    };
    let interrupt = key.is_some();
    let text = with_files(typed.text.trim(), &typed.attachments);
    let text = text.trim();
    if !interrupt && (text.is_empty() || text.len() > MAX_TYPED) {
        return (
            StatusCode::BAD_REQUEST,
            "Nothing to send, or too much at once.",
        )
            .into_response();
    }
    if let Some(key) = key {
        let Some(input) = phone_input(&typed.lane) else {
            return (StatusCode::CONFLICT, NO_TERMINAL).into_response();
        };
        let sent = input.send(Cmd::Input(key)).is_ok();
        return axum::Json(serde_json::json!({ "ok": sent })).into_response();
    }
    match submit::send(&typed.lane, text).await {
        Some(sent) => axum::Json(serde_json::json!({ "ok": sent })).into_response(),
        None => (StatusCode::CONFLICT, NO_TERMINAL).into_response(),
    }
}

/// The least time between two wheel steps a phone sends. Claude Code scrolls one line a step
/// when steps come 40 ms apart and more each when they come faster (measured on 2.1.346:
/// eight steps 40 ms apart moved 8 lines, 35 ms apart 13). A phone's steps arrive in batches,
/// one request at a time, so unspaced they always came fast, and a swipe the phone drew ahead
/// landed lines past the finger.
const WHEEL_GAP: std::time::Duration = std::time::Duration::from_millis(45);
/// The most wheel steps taken from one request: past this, a request would hold the phone's
/// next keystroke for over a second.
const MOST_WHEEL_STEPS: usize = 24;

/// `raw` split into its steps, when it is nothing but SGR mouse wheel steps (`ESC [ < 64 ; x ;
/// y M` up, `65` down).
fn wheel_steps(raw: &str) -> Option<Vec<&str>> {
    let mut steps = Vec::new();
    let mut rest = raw;
    while !rest.is_empty() {
        let end = rest.find('M')? + 1;
        let (step, after) = rest.split_at(end);
        let place = step
            .strip_prefix("\x1b[<64;")
            .or_else(|| step.strip_prefix("\x1b[<65;"))?
            .strip_suffix('M')?;
        if !place.bytes().all(|b| b.is_ascii_digit() || b == b';') {
            return None;
        }
        steps.push(step);
        rest = after;
    }
    Some(steps)
}

/// Each wheel step on its own, `WHEEL_GAP` after the one before; the request ends a gap after
/// the last, so the phone's next one cannot follow it sooner.
async fn send_spaced(input: &std::sync::mpsc::Sender<Cmd>, steps: Vec<&str>) -> bool {
    for step in steps.into_iter().take(MOST_WHEEL_STEPS) {
        if input.send(Cmd::Input(step.as_bytes().to_vec())).is_err() {
            return false;
        }
        tokio::time::sleep(WHEEL_GAP).await;
    }
    true
}

/// What the pty sends back.
///
/// Two kinds on one socket, split the same way the browser's own messages are: bytes are output,
/// text is out of band. So a websocket text frame is the tab's title and never terminal output.
enum Out {
    Started,
    Bytes(Vec<u8>),
    Title(String),
}

/// The program name to show on the tab, from whatever `ps` prints for a pid.
///
/// `comm` is a path on macOS (`/bin/zsh`) and a login shell wears a leading hyphen (`-zsh`), and a
/// tab labelled `/bin/zsh` is a tab labelled nothing.
fn program_name(raw: &str) -> Option<String> {
    let name = raw
        .trim()
        .rsplit('/')
        .next()?
        .trim_start_matches('-')
        .trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// What is running in the foreground of this pty right now — the shell when nothing else is.
fn foreground(pid: i32) -> Option<String> {
    let out = std::process::Command::new("ps")
        .args(["-o", "comm=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    program_name(&String::from_utf8_lossy(&out.stdout))
}

async fn session(
    socket: WebSocket,
    cwd: String,
    launch: Launch,
    size: (u16, u16),
    lane: Option<String>,
) {
    use futures_util::{SinkExt, StreamExt};
    let (mut sender, mut receiver) = socket.split();

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Out>(256);
    let (cmd_tx, cmd_rx) = std::sync::mpsc::channel::<Cmd>();
    // A lane's agent terminal can be typed into from a second screen while this socket owns it.
    let typist = lane.map(|lane| Typist::hold_sized(lane, cmd_tx.clone(), size));
    let screen = typist.as_ref().map(|t| t.screen.clone());
    let mirrored = screen.clone();

    // The pty master is Send but not Sync, so it cannot live in an async task that awaits. One
    // owning thread holds it, reads from it, and applies commands; the async side only moves bytes.
    let process = Arc::new(process::Process::default());
    let owner = process.clone();
    let spawned = std::thread::spawn(move || pty_thread(&cwd, launch, size, out_tx, cmd_rx, owner));

    let (acknowledge, mut closing) = tokio::sync::oneshot::channel();
    let mut pump = tokio::spawn(async move {
        loop {
            let msg = tokio::select! {
                biased;
                _ = &mut closing => break,
                msg = out_rx.recv() => msg,
            };
            let Some(msg) = msg else {
                // The program exited. Tell the desktop that its terminal has ended.
                let _ = sender.send(Message::Close(None)).await;
                break;
            };
            let frame = match msg {
                Out::Started => {
                    if let Some(screen) = &mirrored {
                        screen.started();
                    }
                    continue;
                }
                Out::Bytes(bytes) => {
                    // Mirror the running agent, including its final exit message.
                    if let Some(screen) = &mirrored {
                        screen.push(&bytes);
                    }
                    Message::Binary(bytes.into())
                }
                Out::Title(name) => Message::Text(name.into()),
            };
            if sender.send(frame).await.is_err() {
                break;
            }
        }
        // Reading Close queues its acknowledgment. Even a concurrent output frame that
        // lost the race and failed to send must leave the peer with the queued reply.
        let _ = tokio::time::timeout(CLOSE_ACK_LIMIT, sender.flush()).await;
    });

    loop {
        let msg = tokio::select! {
            m = receiver.next() => match m {
                Some(Ok(m)) => m,
                _ => break,
            },
            _ = &mut pump => break,
        };
        let cmd = match msg {
            Message::Binary(b) => Cmd::Input(b.to_vec()),
            Message::Text(t) if t == CLOSE_AGENT => {
                // A WebSocket Close is acknowledged before cleanup. Instead let the PTY
                // finish and the output pump send Close after the child has been reaped.
                // Shell sockets never own a lane's typist.
                if typist.is_some() {
                    let owner = process.clone();
                    let _ = tokio::task::spawn_blocking(move || owner.close()).await;
                }
                continue;
            }
            Message::Text(t) => {
                // A resize arrives as `\x00cols,rows` — out of band, since everything else the
                // browser sends is keystrokes destined for the shell.
                match t.strip_prefix('\u{0}').and_then(|d| d.split_once(',')) {
                    Some((c, r)) => match (c.parse(), r.parse()) {
                        (Ok(cols), Ok(rows)) => {
                            // The window's size is the terminal's: a watcher draws to it.
                            let mut held = false;
                            if let Some(screen) = &screen {
                                screen.change(|recent| {
                                    recent.desk = (cols, rows);
                                    held = recent.phone.is_some();
                                });
                            }
                            // A phone has the terminal at its own size: the window's is kept
                            // for when it leaves, not applied over it.
                            if held {
                                continue;
                            }
                            Cmd::Resize(cols, rows)
                        }
                        _ => continue,
                    },
                    None => Cmd::Input(t.as_bytes().to_vec()),
                }
            }
            Message::Close(_) => {
                let _ = acknowledge.send(());
                let _ = tokio::time::timeout(CLOSE_ACK_LIMIT, &mut pump).await;
                break;
            }
            _ => continue,
        };
        if cmd_tx.send(cmd).is_err() {
            break;
        }
    }

    // Before the channel's own end: the registry holds a second sender, and the PTY thread ends
    // its program only when every sender is gone. Left until the function returned, a closed
    // terminal kept its agent running with nothing on screen that owned it.
    drop(typist);
    drop(cmd_tx);
    pump.abort();
    drop(receiver);
    // Closing the owning socket has to reach the child independently of the input queue.
    // A full PTY can block write_all until its slave exits. Never join on the async executor.
    let _ = tokio::task::spawn_blocking(move || {
        process.close();
        let _ = spawned.join();
    })
    .await;
}

/// Conversations a Keel terminal is running right now, for the agents with no pid file of their
/// own. Codex and `agy` write nothing that says a process has a session open, and every one Keel
/// follows lives in a Keel PTY — a terminal ends its whole tree when its socket closes — so this
/// is the whole answer to "is it still running".
/// Each value is how many terminals hold the conversation, and when the first of them took it.
type Running = std::collections::HashMap<String, (usize, String)>;

fn running() -> &'static std::sync::Mutex<Running> {
    static RUNNING: std::sync::OnceLock<std::sync::Mutex<Running>> = std::sync::OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

fn owners() -> &'static std::sync::Mutex<std::collections::HashMap<String, u32>> {
    static OWNERS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, u32>>> =
        std::sync::OnceLock::new();
    OWNERS.get_or_init(Default::default)
}
struct TaskProcess(String, u32);
impl Drop for TaskProcess {
    fn drop(&mut self) {
        use crate::lock::Locked;
        let mut owners = owners().locked();
        if owners.get(&self.0) == Some(&self.1) {
            owners.remove(&self.0);
        }
    }
}
/// Source-stop controls can only reach the process registered by this terminal launch.
pub(crate) fn owned_pid(lane: &str) -> Option<u32> {
    use crate::lock::Locked;
    owners().locked().get(lane).copied()
}

/// How many conversations a Keel terminal is running right now.
pub fn open_count() -> usize {
    use crate::lock::Locked;
    running().locked().len()
}

/// The agent process each conversation's terminal runs, so its background commands can be counted.
fn leaders() -> &'static std::sync::Mutex<std::collections::HashMap<String, u32>> {
    static LEADERS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, u32>>> =
        std::sync::OnceLock::new();
    LEADERS.get_or_init(Default::default)
}

/// How many commands the agent running conversation `id` in a Keel terminal left running — every
/// agent alike, from its process tree (`signals::shells`). Zero when no Keel terminal runs it.
pub fn background(id: &str) -> usize {
    use crate::lock::Locked;
    let pid = leaders().locked().get(id).copied();
    pid.map_or(0, crate::signals::shells)
}

/// Whether a Keel terminal is running conversation `id`.
pub fn live(id: &str) -> bool {
    use crate::lock::Locked;
    running().locked().contains_key(id)
}

/// When the terminal running conversation `id` took it, as `turns::now` writes a time — so a turn
/// asked before then is one an earlier process died in.
pub fn live_since(id: &str) -> Option<String> {
    use crate::lock::Locked;
    running().locked().get(id).map(|(_, since)| since.clone())
}

/// One terminal's hold on its conversation, given back however the PTY thread ends — an exit, a
/// kill, a panic — because a conversation left marked live reads as a turn that never ends.
pub(crate) struct Live(String);

impl Live {
    pub(crate) fn hold(id: &str) -> Self {
        Self::since(id, crate::turns::now())
    }

    /// A hold dated from when the terminal started, not from when its id was found: the first
    /// turn is asked before the id is on disk, and dated from the finding it read as a turn an
    /// earlier process died in — closed at once, with no files, checks or commit.
    /// A hold that also names the agent process, for [`background`].
    pub(crate) fn led(self, leader: Option<u32>) -> Self {
        use crate::lock::Locked;
        if let Some(pid) = leader {
            leaders().locked().insert(self.0.clone(), pid);
        }
        self
    }

    pub(crate) fn since(id: &str, started: String) -> Self {
        use crate::lock::Locked;
        running()
            .locked()
            .entry(id.to_string())
            .or_insert_with(|| (0, started))
            .0 += 1;
        Live(id.to_string())
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        use crate::lock::Locked;
        let mut all = running().locked();
        if let Some((n, _)) = all.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                all.remove(&self.0);
                leaders().locked().remove(&self.0);
            }
        }
    }
}

/// How often a terminal whose conversation is not yet named looks for it on disk: one folder
/// listing, for as long as the CLI runs or until it is found.
const LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(2);

/// Own the pty for the life of one session.
fn pty_thread(
    cwd: &str,
    launch: Launch,
    (cols, rows): (u16, u16),
    out: tokio::sync::mpsc::Sender<Out>,
    cmds: std::sync::mpsc::Receiver<Cmd>,
    process: Arc<process::Process>,
) {
    let pty = NativePtySystem::default();
    let Ok(pair) = pty.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) else {
        let _ = out.blocking_send(Out::Bytes(b"could not open a pty\r\n".to_vec()));
        return;
    };

    // Hold task ownership for the terminal lifetime without blocking ordinary idle Git operations.
    let _task_activity = match &launch {
        Launch::Agent {
            repo,
            agent,
            lane: Some(lane),
            session,
            ..
        } => {
            let checkout = camino::Utf8Path::new(cwd);
            match (|| {
                let activity = crate::tasks::hold_ownership(checkout, false)?;
                crate::tasks::register(
                    repo,
                    crate::tasks::Source {
                        lane: lane.clone(),
                        provider: agent.clone(),
                        session: session.clone(),
                        checkout: cwd.to_string(),
                        wt: checkout
                            .strip_prefix(crate::worktree::dir(repo))
                            .ok()
                            .map(|s| s.to_string()),
                    },
                )?;
                crate::guidance::prepare(repo)?;
                Ok::<_, String>(activity)
            })() {
                Ok(activity) => Some(activity),
                Err(error) => {
                    let _ = out.blocking_send(Out::Bytes(format!("{error}\r\n").into_bytes()));
                    return;
                }
            }
        }
        _ => None,
    };
    let task_owner = match &launch {
        Launch::Agent {
            repo,
            lane: Some(lane),
            ..
        } => Some((repo.clone(), lane.clone())),
        _ => None,
    };

    // A Codex or Antigravity terminal names its conversation itself; see `discover`.
    let mut unnamed = match &launch {
        Launch::Agent {
            agent,
            resume: false,
            lane: Some(lane),
            ..
        } if agent != "claude" => Some((
            agent.clone(),
            lane.clone(),
            std::time::SystemTime::now(),
            crate::turns::now(),
        )),
        _ => None,
    };
    // Resumed, the conversation is known from the start; started fresh, once it is found.
    let mut _live = match &launch {
        Launch::Agent { agent, session, .. }
            if agent == "claude" || matches!(&launch, Launch::Agent { resume: true, .. }) =>
        {
            let _ = agent;
            Some(Live::hold(session))
        }
        _ => None,
    };
    let mut looked = std::time::Instant::now();
    let attention = match &launch {
        Launch::Agent {
            agent,
            lane: Some(lane),
            ..
        } if agent == "codex" => Some(crate::terminal_attention::Owner::new(lane)),
        _ => None,
    };
    let mut cmd = match launch {
        Launch::Shell => CommandBuilder::new(shell()),
        Launch::Agent {
            agent,
            repo,
            port,
            session,
            resume,
            lane,
            theme,
        } => {
            // Two agents may share a tree: one reading or planning beside one editing is the
            // point of a shared lane. What must not happen is two *turns* writing it at once,
            // and that is held where it can be seen — a busy terminal session claims
            // `term:<session>` on its tree (non-negotiable 11), so the overlapping turn gets its
            // files noted and nothing committed. Refusing the second terminal outright blocked
            // every second lane in a project behind an idle prompt.
            let checkout = camino::Utf8PathBuf::from(cwd);
            // Installed before its arguments are made, not after: Codex's arguments come from
            // asking `codex mcp list` which servers to switch off, and with no `codex` that
            // failed with "could not ask Codex which MCP servers it has (os error 2)" — the lane
            // died on a step about browsers and the installer below it never ran.
            if !install_first(
                std::ffi::OsStr::new(crate::agent::program_of(&agent)),
                &out,
                &process,
            ) {
                return;
            }
            // A project made while git could not run gets its repository now that git does.
            crate::project::init_owed(&repo);
            match crate::agent::interactive(
                &agent,
                &repo,
                &checkout,
                port,
                &session,
                resume,
                lane.as_deref(),
            ) {
                Ok((program, mut args)) => {
                    // Only Claude's arguments carry `--settings`; Codex and agy ask the terminal.
                    if let Some(v) = args
                        .iter()
                        .position(|a| a == "--settings")
                        .and_then(|i| args.get_mut(i + 1))
                    {
                        *v = crate::agent::themed(std::mem::take(v), theme.as_deref());
                    }
                    // Resolved again: on Windows the program is the file it resolves to, which
                    // did not exist before the install.
                    let program = program
                        .to_str()
                        .map(crate::permissions::program)
                        .unwrap_or(program);
                    let mut c = CommandBuilder::new(program);
                    c.args(args);
                    // A question asked through `ask_user` waits for the person, not for 60 s.
                    c.env("MCP_TOOL_TIMEOUT", crate::askmcp::tool_timeout());
                    if agent == "antigravity" {
                        c.env("KEEL_AGY_PORT", port.to_string());
                        c.env("KEEL_AGY_LANE", lane.as_deref().unwrap_or(""));
                        c.env("KEEL_AGY_MODE", "acceptEdits");
                        c.env("KEEL_AGY_TERMINAL", "1");
                    }
                    if agent == "opencode"
                        && !crate::permissions::trusted(&repo)
                        && crate::opencode::project_config(camino::Utf8Path::new(cwd))
                    {
                        let _ = out.blocking_send(Out::Bytes(
                            format!("{}\r\n", crate::opencode::UNTRUSTED_CONFIG).into_bytes(),
                        ));
                        return;
                    }
                    if agent == "opencode" {
                        // Its gate. Without it this terminal would run commands unasked, so one
                        // that cannot have it does not start.
                        match crate::opencode::launch(&crate::opencode::Run {
                            port,
                            lane: lane.as_deref(),
                            cwd,
                            mode: "acceptEdits",
                            terminal: true,
                            trusted: crate::permissions::trusted(&repo),
                        }) {
                            Ok(launch) => {
                                launch.env.into_iter().for_each(|(k, v)| c.env(k, v));
                                // A server of its own; see `agent::opencode_command`.
                                if launch.major == crate::opencode::Major::Two {
                                    c.arg("--standalone");
                                }
                            }
                            Err(why) if why == crate::opencode::UNSUPPORTED => {
                                let _ = out
                                    .blocking_send(Out::Bytes(format!("{why}\r\n").into_bytes()));
                                return;
                            }
                            Err(why) => {
                                let _ = out.blocking_send(Out::Bytes(
                                    format!(
                                        "Keel could not write OpenCode's approval gate: {why}\r\n"
                                    )
                                    .into_bytes(),
                                ));
                                return;
                            }
                        }
                    }
                    c
                }
                Err(why) => {
                    let _ = out.blocking_send(Out::Bytes(format!("{why}\r\n").into_bytes()));
                    return;
                }
            }
        }
    };
    cmd.cwd(cwd);
    // Not a child of whatever Claude Code session launched Keel — in the shell either, where the
    // person may well type `claude` themselves.
    for name in crate::agent::INHERITED {
        cmd.env_remove(name);
    }
    // Tell the shell what it is talking to, so colour and line editing behave.
    cmd.env("TERM", "xterm-256color");

    let Ok(child) = pair.slave.spawn_command(cmd) else {
        let _ = out.blocking_send(Out::Bytes(
            b"could not start it: is it installed and on PATH?\r\n".to_vec(),
        ));
        return;
    };
    // Taken now: the group outlives its leader, so ending it after an exit needs the number.
    let browser_generation = task_owner
        .as_ref()
        .and_then(|(_, lane)| crate::browser::binding_id(lane));
    let release_browser = || {
        if let Some((_, lane)) = &task_owner {
            crate::browser::release(lane, browser_generation.as_deref());
        }
    };
    let leader = child.process_id();
    _live = _live.map(|l| l.led(leader));
    let _task_process = task_owner.as_ref().and_then(|(_, lane)| {
        leader.map(|pid| {
            use crate::lock::Locked;
            owners().locked().insert(lane.clone(), pid);
            TaskProcess(lane.clone(), pid)
        })
    });
    drop(pair.slave);

    if !process.start(child) {
        release_browser();
        return;
    }
    let Ok(mut reader) = pair.master.try_clone_reader() else {
        process.close();
        release_browser();
        return;
    };
    let titles = out.clone();
    let mut writer = pair.master.take_writer().ok();
    if writer.is_some() {
        let _ = out.blocking_send(Out::Started);
    }

    // Reading is blocking and must not stall command handling.
    let reading_attention = attention.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut parser = crate::terminal_attention::Parser::default();
        loop {
            match std::io::Read::read(&mut reader, &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Some(owner) = &reading_attention {
                        for change in parser.feed(&buf[..n]) {
                            owner.observe(change);
                        }
                    }
                    if out.blocking_send(Out::Bytes(buf[..n].to_vec())).is_err() {
                        // On macOS the slave can wait for its final screen repaint to drain
                        // before exiting. Keep reading without forwarding or storing it.
                        let _ = std::io::copy(&mut reader, &mut std::io::sink());
                        break;
                    }
                }
            }
        }
        if let Some(owner) = reading_attention {
            owner.close();
        }
    });

    // Whatever is in the pty's foreground process group is what the person is running, which is
    // the only honest name for the tab: `zsh` at a prompt, `cargo` while it builds. Polled on the
    // command loop's own timeout rather than from a third thread, and `ps` runs only when the
    // group actually changed — an idle terminal spawns nothing.
    // `pid_t` is `i32` everywhere this runs, and a whole dependency to spell that is not worth it.
    let mut showing: Option<i32> = None;
    let announce = |master: &(dyn portable_pty::MasterPty + Send), showing: &mut Option<i32>| {
        // Windows' ConPTY has no foreground group to read; the tab keeps its plain name there.
        #[cfg(unix)]
        let pgid = master.process_group_leader();
        #[cfg(not(unix))]
        let pgid: Option<i32> = {
            let _ = master;
            None
        };
        if pgid == *showing {
            return true;
        }
        *showing = pgid;
        match pgid.and_then(foreground) {
            Some(name) => titles.blocking_send(Out::Title(name)).is_ok(),
            None => true,
        }
    };
    announce(pair.master.as_ref(), &mut showing);

    loop {
        match cmds.recv_timeout(std::time::Duration::from_millis(700)) {
            Ok(Cmd::Submit(message)) => {
                if let Some(w) = writer.as_mut() {
                    message.write(w);
                }
            }
            Ok(Cmd::Input(bytes)) => {
                if let Some(w) = writer.as_mut() {
                    let _ = std::io::Write::write_all(w, &bytes);
                    let _ = std::io::Write::flush(w);
                }
            }
            Ok(Cmd::Resize(cols, rows)) => {
                let _ = pair.master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        // It exited on its own — `/exit`, ⌃C twice, a crash. Say so, and end the session.
        if !process.running(&titles) {
            break;
        }
        if !announce(pair.master.as_ref(), &mut showing) {
            break;
        }
        if unnamed.is_some() && looked.elapsed() >= LOOK_EVERY {
            looked = std::time::Instant::now();
            if let Some((agent, lane, since, started)) = &unnamed
                && let Some(id) =
                    crate::discover::started(agent, std::path::Path::new(cwd), *since, live, leader)
            {
                _live = Some(Live::since(&id, started.clone()).led(leader));
                if let Some((repo, owner)) = &task_owner {
                    let _ = crate::tasks::session(repo, owner, &id);
                }
                crate::events::emit(
                    "terminal.session",
                    None,
                    serde_json::json!({ "lane": lane, "session": id }),
                );
                unnamed = None;
            }
        }
    }

    if let Some(owner) = attention {
        owner.close();
    }
    process.close();
    release_browser();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn typed(lane: &str, text: &str) -> axum::Json<Typed> {
        axum::Json(Typed {
            lane: lane.into(),
            text: text.into(),
            attachments: Vec::new(),
            key: None,
            raw: None,
            resize: None,
        })
    }

    fn bytes(rx: &std::sync::mpsc::Receiver<Cmd>) -> Vec<Vec<u8>> {
        rx.try_iter()
            .filter_map(|c| match c {
                Cmd::Input(b) => Some(b),
                Cmd::Submit(_) => panic!("unexpected submission in raw input"),
                Cmd::Resize(..) => None,
            })
            .collect()
    }

    /// A phone typing into a lane with no terminal open is told so, not sent into nothing.
    #[tokio::test]
    async fn typing_into_a_lane_with_no_terminal_is_refused() {
        let reply = send(typed("no-terminal-lane", "hello")).await;
        assert_eq!(reply.status(), axum::http::StatusCode::CONFLICT);
    }

    /// Installer output cannot stand in for a prompt, even while the desktop socket is open.
    #[tokio::test]
    async fn a_phone_cannot_watch_or_write_before_the_cli_starts() {
        let lane = "installing-agent";
        let (tx, rx) = std::sync::mpsc::channel();
        let held = Typist::hold_sized(lane.into(), tx, DEFAULT_SIZE);
        held.screen.push(b"Installing...");
        assert!(!attached(lane));
        assert_eq!(
            send(typed(lane, "early")).await.status(),
            axum::http::StatusCode::CONFLICT
        );
        assert!(rx.try_recv().is_err());
        held.screen.started();
        held.screen.push(b"prompt");
        assert!(attached(lane));
        assert_eq!(held.screen.after(None).0.bytes, b"prompt");
    }

    async fn submitted(request: axum::Json<Typed>, rx: &std::sync::mpsc::Receiver<Cmd>) -> Vec<u8> {
        let mut data = Vec::new();
        let (response, ()) = tokio::join!(biased; send(request), async {
            let Cmd::Submit(message) = rx.try_recv().unwrap() else { panic!("missing submission") };
            message.write_with_gap(&mut data, || {});
        });
        assert!(response.status().is_success());
        assert!(rx.try_recv().is_err());
        data
    }

    /// An unmarked single-line burst makes Codex insert a newline instead of submitting.
    #[tokio::test]
    async fn one_line_and_many_lines_both_end_the_paste_before_one_enter() {
        let (tx, rx) = std::sync::mpsc::channel();
        let _held = Typist::hold("typed-lane".into(), tx);
        assert_eq!(
            submitted(typed("typed-lane", "run the tests"), &rx).await,
            b"\x1b[200~run the tests\x1b[201~\r"
        );
        assert_eq!(
            submitted(typed("typed-lane", "one\ntwo"), &rx).await,
            b"\x1b[200~one\ntwo\x1b[201~\r"
        );
        assert_eq!(
            send(typed("typed-lane", "  ")).await.status(),
            axum::http::StatusCode::BAD_REQUEST
        );
    }

    /// Stop is one Esc and no Enter; an attached file is named to the agent after the words.
    #[tokio::test]
    async fn stop_is_an_escape_and_an_attachment_is_named() {
        let (tx, rx) = std::sync::mpsc::channel();
        let _held = Typist::hold("keyed-lane".into(), tx);
        let stop = axum::Json(Typed {
            lane: "keyed-lane".into(),
            text: String::new(),
            attachments: Vec::new(),
            key: Some("interrupt".into()),
            raw: None,
            resize: None,
        });
        assert!(send(stop).await.status().is_success());
        assert_eq!(bytes(&rx), vec![b"\x1b".to_vec()]);
        let shot = crate::agent::Attachment {
            path: ".keel/attachments/1-shot.jpg".into(),
            name: "shot.jpg".into(),
            mime: None,
        };
        let with = axum::Json(Typed {
            lane: "keyed-lane".into(),
            text: String::new(),
            attachments: vec![shot],
            key: None,
            raw: None,
            resize: None,
        });
        let typed = String::from_utf8(submitted(with, &rx).await).unwrap();
        assert!(typed.contains(".keel/attachments/1-shot.jpg") && !typed.contains('\n'));
        assert!(typed.starts_with("\x1b[200~") && typed.ends_with("\x1b[201~\r"));
    }

    /// A second screen that arrives late is sent what the terminal last wrote, then what follows.
    #[test]
    fn a_late_watcher_gets_the_screen_then_what_follows() {
        let screen = Screen::new((110, 34));
        screen.push(b"hello ");
        let (first, at) = screen.after(None);
        assert_eq!(
            (first.bytes.as_slice(), first.reset, first.size),
            (&b"hello "[..], false, (110, 34))
        );
        screen.push(b"world");
        let (then, at) = screen.after(Some(at));
        assert_eq!(then.bytes, b"world");
        assert!(screen.after(Some(at)).0.bytes.is_empty());
    }

    /// The mirror is a ring: it never grows past its bound, and a watcher it has passed is told
    /// to start over rather than being queued for.
    #[test]
    fn the_ring_is_bounded_and_a_watcher_left_behind_is_reset() {
        let screen = Screen::new(DEFAULT_SIZE);
        screen.push(b"old");
        let (_, behind) = screen.after(None);
        screen.push(&vec![b'x'; RING + 100]);
        {
            use crate::lock::Locked;
            assert_eq!(screen.recent.locked().ring.len(), RING);
        }
        let (step, _) = screen.after(Some(behind));
        assert!(step.reset);
        assert_eq!(
            step.bytes.len(),
            CHUNK,
            "one frame at a time, however far behind"
        );
    }

    /// A full-screen program's modes outlive the ring: a screen that opens after they scrolled
    /// out is put in them first, so a phone draws Claude Code on its alternate screen with the
    /// mouse on, and a swipe scrolls it.
    #[test]
    fn modes_that_left_the_ring_are_sent_first() {
        let screen = Screen::new(DEFAULT_SIZE);
        screen.push(b"\x1b[?1049h\x1b[?1000;1006h\x1b[?25l\x1b[?25h\x1b[?2004");
        screen.push(b"h");
        screen.push(&vec![b'x'; RING]);
        let (step, at) = screen.after(None);
        let first = b"\x1b[?25h\x1b[?1000h\x1b[?1006h\x1b[?1049h\x1b[?2004h";
        assert!(step.bytes.starts_with(first));
        assert_eq!(step.bytes[first.len()..], vec![b'x'; CHUNK - first.len()]);
        assert!(!screen.after(Some(at)).0.bytes.starts_with(b"\x1b"));
    }

    /// A phone's wheel steps are taken one by one; anything else typed is not.
    #[test]
    fn only_wheel_steps_are_spaced() {
        let swipe = "\x1b[<64;23;11M\x1b[<65;23;12M";
        assert_eq!(
            wheel_steps(swipe),
            Some(vec!["\x1b[<64;23;11M", "\x1b[<65;23;12M"])
        );
        assert_eq!(wheel_steps("\x1b[<0;23;11M"), None, "a click");
        assert_eq!(wheel_steps("\x1b[<64;23;11Mhi"), None, "typing after");
        assert_eq!(wheel_steps("Make it so"), None);
    }

    /// A terminal that goes ends its watchers, after the last of its output and not before.
    #[test]
    fn a_closed_terminal_ends_its_watchers() {
        let (tx, _rx) = std::sync::mpsc::channel();
        let held = Typist::hold("watched-lane".into(), tx);
        let screen = held.screen.clone();
        screen.push(b"bye");
        drop(held);
        let (last, at) = screen.after(None);
        assert_eq!((last.bytes.as_slice(), last.ended), (&b"bye"[..], true));
        assert!(screen.after(Some(at)).0.ended);
        use crate::lock::Locked;
        assert!(!screens().locked().contains_key("watched-lane"));
    }

    /// The initial high-water mark is fixed even if more bytes arrive during replay.
    #[tokio::test(start_paused = true)]
    async fn history_is_unpaced_and_catches_up_before_a_continuous_writer_stops() {
        use futures_util::StreamExt;
        let (tx, _rx) = std::sync::mpsc::channel();
        let lane = "continuous-replay";
        let held = Typist::hold_sized(lane.into(), tx, DEFAULT_SIZE);
        held.screen.started();
        held.screen.push(&vec![b'x'; RING]);
        let start = tokio::time::Instant::now();
        let response = watch(axum::extract::Query(Watched { lane: lane.into() })).await;
        let mut body = response.into_body().into_data_stream();
        let mut chunks = 0;
        while let Some(bytes) = body.next().await {
            let bytes = bytes.unwrap();
            let event = std::str::from_utf8(&bytes).unwrap();
            if event.contains("event: size") {
                assert!(event.contains(r#""replay":true"#));
            } else if event.contains("event: caught-up") {
                break;
            } else {
                assert!(event.contains("event: out"));
                chunks += 1;
                assert!(chunks <= RING.div_ceil(CHUNK));
                held.screen.push(b"still running");
            }
        }
        assert_eq!(chunks, RING.div_ceil(CHUNK));
        assert_eq!(start.elapsed(), std::time::Duration::ZERO);
    }

    /// A phone watching sizes the terminal to itself; the window's own size is kept and comes
    /// back when the phone goes, and keystrokes arrive exactly as typed, with no Enter added.
    #[tokio::test]
    async fn a_phone_sizes_the_terminal_and_gives_it_back() {
        let (tx, rx) = std::sync::mpsc::channel();
        let held = Typist::hold_sized("fitted-lane".into(), tx, (110, 34));
        held.screen.started();
        let ask = |raw: Option<&str>, resize: Option<Grid>| {
            axum::Json(Typed {
                lane: "fitted-lane".into(),
                text: String::new(),
                attachments: Vec::new(),
                key: None,
                raw: raw.map(str::to_owned),
                resize,
            })
        };
        let grid = Grid { cols: 47, rows: 40 };
        assert!(send(ask(None, Some(grid))).await.status().is_success());
        assert!(matches!(rx.try_recv(), Ok(Cmd::Resize(47, 40))));
        assert_eq!(held.screen.after(None).0.size, (47, 40));
        assert!(send(ask(Some("ls\x03"), None)).await.status().is_success());
        assert!(matches!(rx.try_recv(), Ok(Cmd::Input(b)) if b == b"ls\x03"));
        assert_eq!(
            send(ask(None, Some(Grid { cols: 0, rows: 9 })))
                .await
                .status(),
            axum::http::StatusCode::BAD_REQUEST
        );
        drop(Unfit(held.screen.clone()));
        assert!(matches!(rx.try_recv(), Ok(Cmd::Resize(110, 34))));
        assert_eq!(held.screen.after(None).0.size, (110, 34));
    }

    /// A key is named, never sent as bytes of the phone's choosing.
    #[test]
    fn each_key_is_its_bytes_and_an_unknown_one_is_none() {
        assert_eq!(key_bytes("interrupt").unwrap(), b"\x1b");
        assert_eq!(key_bytes("up").unwrap(), b"\x1b[A");
        assert_eq!(key_bytes("ctrl-c").unwrap(), vec![3]);
        assert_eq!(key_bytes("tab").unwrap(), b"\t");
        for unknown in ["ctrl-", "ctrl-C", "ctrl-cc", "f1", ""] {
            assert!(key_bytes(unknown).is_none(), "{unknown}");
        }
    }

    /// Words cannot carry an escape: one could end the paste they are typed in and turn the
    /// rest into key presses.
    #[test]
    fn typed_words_carry_no_escape_or_control_character() {
        let shot = crate::agent::Attachment {
            path: ".keel/attachments/1-a\x1b[201~\rb.jpg".into(),
            name: "a.jpg".into(),
            mime: None,
        };
        let typed = with_files("one\x1b[201~\rtwo\n\tthree\x07", &[shot]);
        assert!(!typed.contains('\x1b') && !typed.contains('\r') && !typed.contains('\x07'));
        assert!(typed.contains("one[201~two\n\tthree"));
    }

    /// A socket that closes after a newer one took its lane leaves the newer one typeable.
    #[tokio::test]
    async fn an_older_terminal_closing_keeps_the_newer_one() {
        let (old_tx, _old_rx) = std::sync::mpsc::channel();
        let (new_tx, new_rx) = std::sync::mpsc::channel();
        let old = Typist::hold("retaken-lane".into(), old_tx);
        let _new = Typist::hold("retaken-lane".into(), new_tx);
        drop(old);
        assert_eq!(
            submitted(typed("retaken-lane", "still here"), &new_rx).await,
            b"\x1b[200~still here\x1b[201~\r"
        );
    }

    /// A shell starts at the size the page measured, so its first prompt is drawn for the panel
    /// it is in; a size that is not a measurement falls back to 80×24.
    #[test]
    fn a_terminal_starts_at_the_size_the_page_measured() {
        assert_eq!(starting_size(Some(120), Some(9)), (120, 9));
        assert_eq!(starting_size(None, None), DEFAULT_SIZE);
        assert_eq!(starting_size(Some(120), None), DEFAULT_SIZE);
        assert_eq!(starting_size(Some(0), Some(9)), DEFAULT_SIZE);
        assert_eq!(starting_size(Some(120), Some(60_000)), DEFAULT_SIZE);
    }

    /// What `ps -o comm=` actually prints, on both platforms and for a login shell.
    /// A conversation is live while any terminal holds it, and not after the last lets go.
    #[test]
    fn a_terminal_is_live_until_its_pty_ends() {
        let (a, b) = (Live::hold("live-test"), Live::hold("live-test"));
        assert!(live("live-test"));
        drop(a);
        assert!(live("live-test"), "the second terminal still has it");
        drop(b);
        assert!(!live("live-test"));
    }

    /// A session id goes on a command line, so nothing that reads as a flag gets there.
    #[test]
    fn a_session_id_cannot_be_a_flag() {
        assert!(plausible_session(
            "claude",
            "6aa9ed86-7016-449f-958b-b65909ed4c3b"
        ));
        assert!(!plausible_session("claude", "-"));
        assert!(!plausible_session("claude", "--------"));
        assert!(!plausible_session("claude", "--resume"));
        assert!(!plausible_session("claude", "../../etc"));
        assert!(plausible_session(
            "opencode",
            "ses_d2ab1f236ffe653qD8y3KZ8nS5"
        ));
        // A new OpenCode lane carries Keel's preassigned UUID until the CLI confirms its own id.
        assert!(plausible_session(
            "opencode",
            "6aa9ed86-7016-449f-958b-b65909ed4c3b"
        ));
        assert!(!plausible_session("opencode", "ses_a_b"));
        assert!(!plausible_session("opencode", "ses_a1' --"));
    }

    #[test]
    fn a_tab_is_named_after_the_program_not_its_path() {
        assert_eq!(program_name("/bin/zsh\n").as_deref(), Some("zsh"));
        assert_eq!(program_name("-zsh").as_deref(), Some("zsh"));
        assert_eq!(program_name("cargo\n").as_deref(), Some("cargo"));
        assert_eq!(program_name("/usr/bin/vim ").as_deref(), Some("vim"));
        // A dead pid prints nothing, and an empty tab title is worse than the number it replaces.
        assert_eq!(program_name(""), None);
        assert_eq!(program_name("  \n"), None);
    }
}
