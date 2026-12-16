//! The Oya Factory account this computer is signed in to, which is what "4G" is paid for through.
//!
//! The relay decides whether a computer may use it by asking the account's server what plan it
//! is on, so the gateway holds a key for that account and presents it. Signing in: this listens
//! on loopback, the person signs in at oyafactory.com with GitHub in their own browser and
//! presses Connect, the browser comes back here with a one-use code, and the code is exchanged
//! for a token (`oyf_…`) that is good for asking the plan and nothing else.
//!
//! The token is still a credential, so it is kept in the system keychain and nowhere else —
//! never `state.json`, never a log — and a machine with no keychain is told so instead of getting
//! a file. Signing out forgets it here and asks oyafactory.com to revoke it. A key from the older
//! oyabrowser.com sign-in, kept from before, still loads and is still presented: the relay sends
//! each kind to its own server.
//!
//! Here and not in the shell because the gateway is what dials the relay, already has the
//! keychain, a browser opener and an HTTP client, and outlives the Settings window: a sign-in
//! under way is not lost by closing it.
use crate::{lock::Locked, serve::in_blocking};
use axum::{
    Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Html,
    routing::get,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{oneshot, watch};

/// Where accounts live.
const OYA: &str = "https://oyafactory.com";
/// How long a sign-in may take: the account service's own limit for a one-use code.
pub const SIGN_IN: Duration = Duration::from_secs(300);
/// How long oyafactory.com has to answer one request.
const ASK: Duration = Duration::from_secs(10);
/// The one path the account service will send a browser back to (`account/src/index.ts`, LOOPBACK).
const CALLBACK: &str = "/oya-desktop/callback";
/// The account service takes a state of exactly this many random bytes, as hex.
const STATE_BYTES: usize = 32;
const SERVICE: &str = "ai.oya.keel";
const ENTRY: &str = "oya-account";
const DONE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Oya Factory</title>\
                    <p>Signed in. You can close this tab and go back to Oya Factory.</p>";

/// What Settings draws about the account.
#[derive(Clone, Default, PartialEq, Serialize)]
pub struct Shown {
    /// `signed-out`, `signing-in` or `signed-in`.
    pub state: &'static str,
    pub email: Option<String>,
    /// Why sign-in failed when no usable key remains: `timed-out`, `mismatch`, `failed`, `keychain`.
    pub error: Option<&'static str>,
    /// Signed in with a key from the older oyabrowser.com sign-in, which stops unlocking 4G at
    /// the cut-over (`relay/protocol.json`): Settings says so, and to sign in again before then.
    pub legacy: bool,
}

impl Shown {
    fn out(error: Option<&'static str>) -> Self {
        Self {
            state: "signed-out",
            email: None,
            error,
            legacy: false,
        }
    }

    fn of(stored: &Stored) -> Self {
        Self {
            state: "signed-in",
            // "@login" for an Oya Factory account, the address for an older Oya Browser one.
            email: stored
                .login
                .as_ref()
                .map(|login| format!("@{login}"))
                .or_else(|| stored.email.clone()),
            error: None,
            legacy: !stored.key.starts_with("oyf_"),
        }
    }
}

/// What is kept: the key, and the address to show beside "Signed in as".
#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    key: String,
    /// What an oyabrowser.com sign-in showed beside "Signed in as". Kept so an older key still reads.
    #[serde(default)]
    email: Option<String>,
    /// The GitHub login an oyafactory.com sign-in is for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    login: Option<String>,
}

/// The account, as the gateway holds it.
pub struct Account {
    shown: watch::Sender<Shown>,
    /// The key the relay is shown. Its changes end and restart the relay connection.
    key: watch::Sender<Option<String>>,
    /// The key version the relay rejected. A canceled sign-in still presents that version.
    rejected: Mutex<Option<watch::Receiver<Option<String>>>>,
    /// The sign-in under way, if one is.
    attempt: Mutex<Option<tokio::task::AbortHandle>>,
    /// What is signed in now, so a sign-in that comes to nothing can say so again.
    held: Mutex<Option<Stored>>,
    /// Moves with every sign-in, cancel and sign-out. An attempt that finds it moved was
    /// overtaken, and must leave nothing behind: its write cannot be stopped once begun.
    generation: std::sync::atomic::AtomicU64,
}

/// In a development build a test stands in for the keychain and for oyabrowser.com, because
/// the tests start the real binary and must touch neither. Never read in a release build.
fn seam(name: &str) -> Option<String> {
    cfg!(debug_assertions)
        .then(|| std::env::var(name).ok())
        .flatten()
        .filter(|value| !value.is_empty())
}

/// Whether a test has taken the keychain's place: then nothing here reads, writes or deletes
/// the real one.
fn in_memory() -> bool {
    seam("KEEL_ACCOUNT_KEY").is_some() || seam("KEEL_OYA_URL").is_some()
}

/// Whether a test stands in for oyafactory.com. Then no browser is opened: the test's server
/// is asked for the sign-in page directly, and plays the person. Only a loopback stand-in is a
/// test's: a development build pointed at a deployed dev service signs in in a real browser.
pub fn stubbed() -> bool {
    seam("KEEL_OYA_URL").is_some_and(|url| loopback(&url))
}

fn loopback(url: &str) -> bool {
    ["http://127.0.0.1", "http://localhost", "http://[::1]"]
        .iter()
        .filter_map(|prefix| url.strip_prefix(prefix))
        .any(|rest| rest.is_empty() || rest.starts_with([':', '/']))
}

fn base() -> String {
    seam("KEEL_OYA_URL").unwrap_or_else(|| OYA.to_string())
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ENTRY).map_err(|e| e.to_string())
}

fn read() -> Option<Stored> {
    if let Some(key) = seam("KEEL_ACCOUNT_KEY") {
        return Some(Stored {
            key,
            email: None,
            login: None,
        });
    }
    if in_memory() {
        return None;
    }
    serde_json::from_str(&entry().ok()?.get_password().ok()?).ok()
}

fn write(stored: &Stored) -> Result<(), String> {
    if in_memory() {
        return Ok(());
    }
    let json = serde_json::to_string(stored).map_err(|e| e.to_string())?;
    entry()?.set_password(&json).map_err(|e| e.to_string())
}

fn forget() {
    if in_memory() {
        return;
    }
    if let Ok(entry) = entry() {
        let _ = entry.delete_credential();
    }
}

impl Account {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            shown: watch::Sender::new(Shown::out(None)),
            key: watch::Sender::new(None),
            rejected: Mutex::default(),
            attempt: Mutex::default(),
            held: Mutex::default(),
            generation: std::sync::atomic::AtomicU64::new(0),
        })
    }

    /// Read what the keychain holds. Once, at start: after that this process is the only writer.
    pub async fn load(&self) {
        // Unless the person has already acted: what they did since start is newer than this.
        if let Some(stored) = in_blocking(read).await
            && self.current(0)
        {
            self.signed_in(stored);
        }
    }

    pub fn shown(&self) -> Shown {
        self.shown.borrow().clone()
    }

    /// Moves whenever what Settings draws has changed.
    pub fn watch(&self) -> watch::Receiver<Shown> {
        self.shown.subscribe()
    }

    /// The key to present, and word of every change to it.
    pub fn key(&self) -> watch::Receiver<Option<String>> {
        self.key.subscribe()
    }

    /// Remember the dial's observed version across idle, without copying the credential.
    pub(super) fn relay_rejected(&self, dial: &watch::Receiver<Option<String>>) {
        *self.rejected.locked() = Some(dial.clone());
    }

    /// A confirmed connection proves this sign-in works again.
    pub(super) fn relay_connected(&self) {
        self.rejected.locked().take();
    }

    /// Only the rejected sign-in needs replacing, even if the next one has the same login.
    pub(super) fn relay_sign_in_required(&self) -> bool {
        self.rejected
            .locked()
            .as_ref()
            .is_some_and(|dial| matches!(dial.has_changed(), Ok(false)))
    }

    fn signed_in(&self, stored: Stored) {
        *self.held.locked() = Some(stored.clone());
        let shown = Shown::of(&stored);
        self.key.send_replace(Some(stored.key));
        self.shown.send_replace(shown);
    }

    /// What to show when a sign-in ends without one: still signed in if a key is held, because
    /// "signed out" over a key that is still presented would leave no way to remove it.
    fn rest(&self, error: Option<&'static str>) {
        let shown = match self.held.locked().as_ref() {
            // The old account still exists, but it cannot recover 4G. Keep the reason
            // replacing it failed so Settings can distinguish a failure from Cancel.
            Some(stored) if self.relay_sign_in_required() => Shown {
                error,
                ..Shown::of(stored)
            },
            Some(stored) => Shown::of(stored),
            None => Shown::out(error),
        };
        self.shown.send_replace(shown);
    }

    /// End whatever sign-in is under way and return the generation a new one would run as.
    fn supersede(&self) -> u64 {
        if let Some(attempt) = self.attempt.locked().take() {
            attempt.abort();
        }
        let order = std::sync::atomic::Ordering::SeqCst;
        self.generation.fetch_add(1, order) + 1
    }

    fn current(&self, generation: u64) -> bool {
        self.generation.load(std::sync::atomic::Ordering::SeqCst) == generation
    }

    /// Begin signing in: `open` is handed the address for the person's browser. Replaces a
    /// sign-in already under way, and always ends — signed in, or as it was with a reason.
    pub async fn sign_in(self: &Arc<Self>, open: impl FnOnce(String) + Send + 'static) {
        // Bound first: from here to the stored handle nothing waits, so two requests at once
        // cannot leave an attempt nobody can end.
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await;
        let generation = self.supersede();
        let Ok(listener) = listener else {
            return self.rest(Some("failed"));
        };
        self.shown.send_replace(Shown {
            state: "signing-in",
            ..Shown::default()
        });
        let account = self.clone();
        let task = tokio::spawn(async move {
            let overtaken = account.clone();
            let still = move || overtaken.current(generation);
            let attempt = tokio::time::timeout(SIGN_IN, attempt(listener, open, still)).await;
            if !account.current(generation) {
                return;
            }
            match attempt.unwrap_or(Err("timed-out")) {
                Ok(stored) => account.signed_in(stored),
                Err(why) => account.rest(Some(why)),
            }
        });
        *self.attempt.locked() = Some(task.abort_handle());
    }

    /// Give up a sign-in under way. Nothing changed, so nothing is said.
    pub fn cancel(&self) {
        self.supersede();
        if self.shown.borrow().state == "signing-in" {
            self.rest(None);
        }
    }

    /// Forget the key on this computer, and ask oyafactory.com to revoke it.
    pub async fn sign_out(&self) {
        self.supersede();
        if let Some(held) = self.held.locked().take() {
            tokio::spawn(revoke(held.key));
        }
        in_blocking(forget).await;
        self.key.send_replace(None);
        self.shown.send_replace(Shown::out(None));
    }
}

/// What the callback route needs to tell this sign-in's return from anything else's.
#[derive(Clone)]
struct Expected {
    state: String,
    host: String,
    code: Arc<Mutex<Option<oneshot::Sender<String>>>>,
}

fn same(a: &str, b: &str) -> bool {
    // Hashes compared, so the time taken says nothing about where two states differ.
    Sha256::digest(a.as_bytes()) == Sha256::digest(b.as_bytes())
}

/// The browser coming back from oyafactory.com. Anything that is not exactly this sign-in's
/// return is refused and leaves the sign-in waiting: a page that guesses the port must not be
/// able to end it.
async fn returned(
    State(expected): State<Expected>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Html<&'static str>, StatusCode> {
    // no-blocking: header and string comparisons, and a send on a channel.
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    let (Some(code), Some(state)) = (query.get("code"), query.get("state")) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    if host != Some(&expected.host) || query.len() != 2 || code.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !same(state, &expected.state) {
        return Err(StatusCode::BAD_REQUEST);
    }
    match expected.code.locked().take() {
        Some(waiting) => {
            let _ = waiting.send(code.clone());
            Ok(Html(DONE))
        }
        None => Err(StatusCode::GONE),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// One sign-in, from the listener to the stored key. The caller bounds it with [`SIGN_IN`].
async fn attempt(
    listener: tokio::net::TcpListener,
    open: impl FnOnce(String) + Send + 'static,
    still: impl Fn() -> bool + Send + 'static,
) -> Result<Stored, &'static str> {
    let port = listener.local_addr().map_err(|_| "failed")?.port();
    let mut random = [0u8; STATE_BYTES];
    getrandom::fill(&mut random).map_err(|_| "failed")?;
    let state = hex(&random);
    let (code, coded) = oneshot::channel();
    let expected = Expected {
        state: state.clone(),
        host: format!("127.0.0.1:{port}"),
        code: Arc::new(Mutex::new(Some(code))),
    };
    let app = Router::new()
        .route(CALLBACK, get(returned))
        .with_state(expected);
    let serving = tokio::spawn(async move {
        let service = app.into_make_service_with_connect_info::<SocketAddr>();
        let _ = axum::serve(listener, service).await;
    });
    // Dropped however this ends, so the port is never left listening.
    let _serving = Serving(serving.abort_handle());
    let callback = format!("http://127.0.0.1:{port}{CALLBACK}");
    let url = reqwest::Url::parse_with_params(
        &format!("{}/account/connect", base()),
        [("callback", &callback), ("state", &state)],
    )
    .map_err(|_| "failed")?;
    in_blocking(move || open(url.to_string())).await;
    let code = coded.await.map_err(|_| "failed")?;
    let stored = claim(&code).await?;
    let kept = stored.clone();
    // Cancelled or signed out while the keychain was being written: a blocking write cannot be
    // stopped, so it is undone here, by the same thread, in order.
    let written = move || {
        let written = write(&kept);
        if written.is_ok() && !still() {
            forget();
        }
        written
    };
    in_blocking(written).await.map_err(|_| "keychain")?;
    Ok(stored)
}

/// Stops the callback listener when a sign-in ends.
struct Serving(tokio::task::AbortHandle);

impl Drop for Serving {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[derive(Deserialize)]
struct Claimed {
    token: String,
    login: String,
}

/// What a login may be: GitHub's own rule, so nothing else is ever drawn as one.
fn a_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= 39
        && login.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Exchange the one-use code for this computer's token, and the login it is for.
async fn claim(code: &str) -> Result<Stored, &'static str> {
    let client = reqwest::Client::builder()
        // An answer from anywhere else is not oyafactory.com's answer.
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ASK)
        .build()
        .map_err(|_| "failed")?;
    let claimed = client
        .post(format!("{}/api/connect/claim", base()))
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .map_err(|_| "failed")?;
    if !claimed.status().is_success() {
        return Err("mismatch");
    }
    let Claimed { token, login } = claimed.json::<Claimed>().await.map_err(|_| "failed")?;
    if token.is_empty() {
        return Err("failed");
    }
    Ok(Stored {
        key: token,
        email: None,
        login: a_login(&login).then_some(login),
    })
}

/// What a paired phone needs to buy the plan for this computer's account in the App Store: who
/// is signed in, whether the plan is on, and the account's purchase token (`apple_account`), which
/// an App Store purchase carries so oyafactory.com can tell whose it is. Nothing when nobody is
/// signed in with an Oya Factory account, or oyafactory.com does not answer.
pub async fn for_phone(key: Option<String>) -> Option<serde_json::Value> {
    // no-blocking: one bounded request to oyafactory.com, awaited.
    for_phone_at(&base(), key).await
}

async fn for_phone_at(base: &str, key: Option<String>) -> Option<serde_json::Value> {
    let key = key.filter(|key| key.starts_with("oyf_"))?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ASK)
        .build()
        .ok()?;
    let answer = client
        .get(format!("{base}/api/whoami"))
        .bearer_auth(key)
        .send()
        .await
        .ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let who: serde_json::Value = answer.json().await.ok()?;
    // Only what the phone uses: never the token, and nothing a later field might add.
    Some(serde_json::json!({
        "login": who["login"],
        "plan": who["plan"],
        "apple": who["apple"],
        "apple_account": who["apple_account"],
    }))
}

/// The longest server sentence passed on to a person: oyafactory.com's refusals are one line.
const SAID_MAX: usize = 300;

fn client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        // An answer from anywhere else is not oyafactory.com's answer.
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ASK)
        .build()
        .ok()
}

/// A refusal's own words, made safe to draw: one line, bounded.
async fn words(answer: reqwest::Response) -> String {
    let text = answer.text().await.unwrap_or_default();
    text.lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(SAID_MAX)
        .collect()
}

/// Tell oyafactory.com that Oya Factory just pushed `sha` to pull request `pr` of `repo`, so a
/// team's "Oya Factory" check on it passes. Called by the daemon that pushed, which reads the
/// key from the keychain itself. The line to show, if there is one: nothing for a repository no
/// team has, or for a computer signed in to no Oya Factory account — most people never use teams,
/// and the check on GitHub says what to do for those who do.
pub async fn attest(repo: &str, sha: &str, pr: u64) -> Option<String> {
    // no-blocking: one keychain read off the executor and one bounded request.
    let key = in_blocking(read).await?.key;
    attest_at(&base(), &key, repo, sha, pr).await
}

async fn attest_at(base: &str, key: &str, repo: &str, sha: &str, pr: u64) -> Option<String> {
    if !key.starts_with("oyf_") {
        return None;
    }
    let fail = |why: &str| {
        Some(format!(
            "Oya Factory couldn't record this push, so the “Oya Factory” check on GitHub will fail. Once this is fixed, open the pull request from here again: {why}"
        ))
    };
    let Some(answer) = client()?
        .post(format!("{base}/api/team/attest"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "repo": repo, "sha": sha, "pr": pr }))
        .send()
        .await
        .ok()
    else {
        return fail("oyafactory.com didn't answer.");
    };
    match answer.status() {
        status if status.is_success() => {
            let body: serde_json::Value = answer.json().await.unwrap_or_default();
            (body["result"] == "recorded")
                .then(|| "Recorded for the team’s “Oya Factory” check.".to_string())
        }
        StatusCode::UNAUTHORIZED => {
            fail("this computer's sign-in was removed. Sign in again in Settings › Devices.")
        }
        StatusCode::FORBIDDEN => fail(&words(answer).await),
        _ => fail("oyafactory.com didn't answer."),
    }
}

/// What Settings › Teams draws: the teams the signed-in account is on, or why there are none to show.
pub async fn teams(key: Option<String>) -> serde_json::Value {
    // no-blocking: one bounded request to oyafactory.com, awaited.
    teams_at(&base(), key).await
}

async fn teams_at(base: &str, key: Option<String>) -> serde_json::Value {
    let Some(key) = key.filter(|key| key.starts_with("oyf_")) else {
        return serde_json::json!({ "state": "signed-out" });
    };
    let asked = match client() {
        Some(client) => client
            .get(format!("{base}/api/team"))
            .bearer_auth(key)
            .send()
            .await
            .ok(),
        None => None,
    };
    let Some(answer) = asked.filter(|a| a.status().is_success()) else {
        return serde_json::json!({ "state": "unreachable" });
    };
    match answer.json::<serde_json::Value>().await {
        Ok(body) if body["teams"].is_array() => {
            serde_json::json!({ "state": "ok", "teams": body["teams"] })
        }
        _ => serde_json::json!({ "state": "unreachable" }),
    }
}

/// Join a team with an invitation code: the team and its repositories, or the sentence that says
/// why not, in oyafactory.com's words when it gave some.
pub async fn join(key: Option<String>, code: &str) -> Result<serde_json::Value, String> {
    // no-blocking: one bounded request to oyafactory.com, awaited.
    join_at(&base(), key, code).await
}

async fn join_at(base: &str, key: Option<String>, code: &str) -> Result<serde_json::Value, String> {
    let key = key
        .filter(|key| key.starts_with("oyf_"))
        .ok_or("Sign in with GitHub in Settings › Devices first.")?;
    let answer = client()
        .ok_or("oyafactory.com didn't answer. Try again in a minute.")?
        .post(format!("{base}/api/team/join"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .map_err(|_| "oyafactory.com didn't answer. Try again in a minute.")?;
    let status = answer.status();
    if status.is_success() {
        return answer
            .json()
            .await
            .map_err(|_| "oyafactory.com answered with something unexpected.".into());
    }
    if status.is_client_error() {
        return Err(words(answer).await);
    }
    Err("oyafactory.com didn't answer. Try again in a minute.".into())
}

/// Ask oyafactory.com to revoke a token this computer is letting go of. Best effort and bounded:
/// signing out has already happened here whatever it answers, and an older oyabrowser.com key
/// is not this server's to revoke.
async fn revoke(key: String) {
    if !key.starts_with("oyf_") {
        return;
    }
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ASK)
        .build()
    else {
        return;
    };
    let _ = client
        .delete(format!("{}/api/token", base()))
        .bearer_auth(key)
        .send()
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expected(port: u16) -> (Expected, oneshot::Receiver<String>) {
        let (code, coded) = oneshot::channel();
        let expected = Expected {
            state: "a".repeat(64),
            host: format!("127.0.0.1:{port}"),
            code: Arc::new(Mutex::new(Some(code))),
        };
        (expected, coded)
    }

    async fn ask(
        expected: &Expected,
        host: &str,
        query: &[(&str, &str)],
    ) -> Result<Html<&'static str>, StatusCode> {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        let query = query
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        returned(State(expected.clone()), headers, Query(query)).await
    }

    /// Only this sign-in's own return ends it; anything else leaves it waiting for the real one.
    #[tokio::test]
    async fn only_the_expected_return_is_taken() {
        let (expected, mut coded) = expected(4321);
        let state = "a".repeat(64);
        let good = [("code", "c0de"), ("state", state.as_str())];
        let wrong_state = [("code", "c0de"), ("state", "b")];
        let extra = [("code", "c0de"), ("state", state.as_str()), ("x", "y")];
        let no_code = [("code", ""), ("state", state.as_str())];
        for (host, query) in [
            ("127.0.0.1:4321", &wrong_state[..]),
            ("127.0.0.1:4321", &extra[..]),
            ("127.0.0.1:4321", &no_code[..]),
            ("127.0.0.1:4321", &good[..1]),
            ("localhost:4321", &good[..]),
            ("evil.example", &good[..]),
        ] {
            let refused = ask(&expected, host, query).await;
            assert_eq!(refused.err(), Some(StatusCode::BAD_REQUEST), "{host}");
        }
        assert!(coded.try_recv().is_err(), "a refused return ended it");
        assert!(ask(&expected, "127.0.0.1:4321", &good).await.is_ok());
        assert_eq!(coded.await.unwrap(), "c0de");
        let again = ask(&expected, "127.0.0.1:4321", &good).await;
        assert_eq!(again.err(), Some(StatusCode::GONE), "a code taken twice");
    }

    /// A sign-in nobody finishes ends, says it was cancelled or replaced, and leaves no port.
    #[tokio::test]
    async fn a_sign_in_can_be_cancelled_and_replaced() {
        let account = Account::new();
        let (opened, first) = std::sync::mpsc::channel();
        account.sign_in(move |url| opened.send(url).unwrap()).await;
        assert_eq!(account.shown().state, "signing-in");
        let url = tokio::task::spawn_blocking(move || first.recv().unwrap())
            .await
            .unwrap();
        let url = reqwest::Url::parse(&url).unwrap();
        let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(url.path(), "/account/connect");
        assert_eq!(query["state"].len(), STATE_BYTES * 2);
        let callback = reqwest::Url::parse(&query["callback"]).unwrap();
        assert_eq!(callback.host_str(), Some("127.0.0.1"));
        assert_eq!(callback.path(), CALLBACK);
        let port = callback.port().unwrap();
        account.cancel();
        assert!(account.shown() == Shown::out(None));
        // The listener goes with the attempt.
        let mut gone = false;
        for _ in 0..100 {
            gone = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .await
                .is_err();
            if gone {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(gone, "a cancelled sign-in left its port open");
        account.sign_in(|_| {}).await;
        account.sign_in(|_| {}).await;
        assert_eq!(account.shown().state, "signing-in");
        account.cancel();
    }

    /// Signing in again and giving up leaves the account as it was: shown signed out over a key
    /// still held, there would be no way left to remove it.
    #[tokio::test]
    async fn giving_up_a_second_sign_in_keeps_the_first() {
        let account = Account::new();
        account.signed_in(Stored {
            key: "k".into(),
            email: Some("mo@example.test".into()),
            login: None,
        });
        account.relay_rejected(&account.key());
        account.sign_in(|_| {}).await;
        assert_eq!(account.shown().state, "signing-in");
        account.cancel();
        assert_eq!(account.shown().state, "signed-in");
        assert_eq!(account.shown().email.as_deref(), Some("mo@example.test"));
        assert_eq!(account.shown().error, None);
        assert_eq!(account.key().borrow().as_deref(), Some("k"));
        assert!(account.relay_sign_in_required());
        account.relay_connected();
        assert!(!account.relay_sign_in_required());
    }

    /// Nobody coming back is a reason, not a wait without end.
    #[tokio::test(start_paused = true)]
    async fn a_sign_in_nobody_finishes_times_out() {
        let account = Account::new();
        account.sign_in(|_| {}).await;
        let mut shown = account.watch();
        tokio::time::sleep(SIGN_IN + Duration::from_secs(1)).await;
        let ended = shown.wait_for(|s| s.state == "signed-out").await.unwrap();
        assert_eq!(ended.error, Some("timed-out"));
        assert!(account.key().borrow().is_none());
    }

    /// A key the relay rejected cannot mask a failed attempt to replace it.
    #[tokio::test(start_paused = true)]
    async fn a_failed_replacement_of_a_rejected_sign_in_stays_visible_until_recovery() {
        let account = Account::new();
        let stored = Stored {
            key: "oyf_test".into(),
            email: None,
            login: Some("person".into()),
        };
        account.signed_in(stored.clone());
        account.relay_rejected(&account.key());
        account.sign_in(|_| {}).await;
        let mut shown = account.watch();
        tokio::time::sleep(SIGN_IN + Duration::from_secs(1)).await;
        let ended = shown
            .wait_for(|s| s.state == "signed-in")
            .await
            .unwrap()
            .clone();
        assert_eq!(ended.error, Some("timed-out"));
        assert!(account.relay_sign_in_required());
        account.signed_in(stored);
        assert!(!account.relay_sign_in_required());
        assert_eq!(account.shown().error, None);
    }

    /// A phone is told whose account this computer holds and its purchase token, and nothing
    /// else oyafactory.com says; with no Oya Factory account, or no answer, it is told nothing.
    #[tokio::test]
    async fn a_phone_learns_the_account_to_buy_for_and_nothing_more() {
        use axum::{Json, routing::get};
        let app = Router::new().route(
            "/api/whoami",
            get(|headers: HeaderMap| async move {
                if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer oyf_good") {
                    return Err(StatusCode::UNAUTHORIZED);
                }
                Ok(Json(serde_json::json!({ "login": "mo", "plan": "none", "apple": false, "apple_account": "u-1", "secret": "x" })))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let said = for_phone_at(&base, Some("oyf_good".into())).await.unwrap();
        assert_eq!(
            said,
            serde_json::json!({ "login": "mo", "plan": "none", "apple": false, "apple_account": "u-1" })
        );
        assert!(for_phone_at(&base, Some("oyf_gone".into())).await.is_none());
        assert!(
            for_phone_at(&base, Some("an-oya-browser-key".into()))
                .await
                .is_none()
        );
        assert!(for_phone_at(&base, None).await.is_none());
    }

    /// oyafactory.com's team routes, as each answer would come: `oyf_member` is on the team that
    /// has `acme/app`; `oyf_stranger` is not; `oyf_gone` was removed; anything else has no answer.
    async fn teams_server() -> String {
        use axum::{Json, routing::post};
        let who = |headers: &HeaderMap| {
            headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string()
        };
        let app = Router::new()
            .route(
                "/api/team/attest",
                post(
                    move |headers: HeaderMap, Json(body): Json<serde_json::Value>| async move {
                        match (who(&headers).as_str(), body["repo"].as_str()) {
                            ("Bearer oyf_member", Some("acme/app")) => {
                                Ok(Json(serde_json::json!({ "result": "recorded" })))
                            }
                            ("Bearer oyf_member", _) => {
                                Ok(Json(serde_json::json!({ "result": "none" })))
                            }
                            ("Bearer oyf_stranger", _) => Err((
                                StatusCode::FORBIDDEN,
                                "You're not on the team for acme/app.\nsecond line".to_string(),
                            )),
                            ("Bearer oyf_gone", _) => {
                                Err((StatusCode::UNAUTHORIZED, String::new()))
                            }
                            _ => Err((StatusCode::BAD_GATEWAY, String::new())),
                        }
                    },
                ),
            )
            .route(
                "/api/team/join",
                post(move |Json(body): Json<serde_json::Value>| async move {
                    if body["code"] == "GOOD" {
                        return Ok(Json(
                            serde_json::json!({ "team": "Platform", "repos": ["acme/app"] }),
                        ));
                    }
                    Err((
                        StatusCode::FORBIDDEN,
                        "This invitation is for another GitHub account.".to_string(),
                    ))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        base
    }

    const SHA: &str = "cccccccccccccccccccccccccccccccccccccccc";

    #[tokio::test]
    async fn a_recorded_push_says_so_and_a_repository_no_team_has_says_nothing() {
        let base = teams_server().await;
        assert!(
            attest_at(&base, "oyf_member", "acme/app", SHA, 7)
                .await
                .unwrap()
                .starts_with("Recorded")
        );
        assert!(
            attest_at(&base, "oyf_member", "me/hobby", SHA, 7)
                .await
                .is_none()
        );
        // Signed in to no Oya Factory account: no team can be asked about, and most people have none.
        assert!(
            attest_at(&base, "an-oya-browser-key", "acme/app", SHA, 7)
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_push_that_could_not_be_recorded_says_why_and_that_the_check_will_fail() {
        let base = teams_server().await;
        let stranger = attest_at(&base, "oyf_stranger", "acme/app", SHA, 7)
            .await
            .unwrap();
        assert!(
            stranger.contains("check on GitHub will fail")
                && stranger.ends_with("You're not on the team for acme/app.")
        );
        assert!(
            attest_at(&base, "oyf_gone", "acme/app", SHA, 7)
                .await
                .unwrap()
                .contains("Sign in again")
        );
        assert!(
            attest_at(&base, "oyf_other", "acme/app", SHA, 7)
                .await
                .unwrap()
                .contains("didn't answer")
        );
        assert!(
            attest_at("http://127.0.0.1:1", "oyf_member", "acme/app", SHA, 7)
                .await
                .unwrap()
                .contains("didn't answer")
        );
    }

    #[tokio::test]
    async fn joining_a_team_gives_its_repositories_or_oyafactorys_own_reason() {
        let base = teams_server().await;
        let joined = join_at(&base, Some("oyf_member".into()), "GOOD")
            .await
            .unwrap();
        assert_eq!(
            joined,
            serde_json::json!({ "team": "Platform", "repos": ["acme/app"] })
        );
        assert_eq!(
            join_at(&base, Some("oyf_member".into()), "BAD")
                .await
                .unwrap_err(),
            "This invitation is for another GitHub account."
        );
        assert!(
            join_at(&base, None, "GOOD")
                .await
                .unwrap_err()
                .contains("Sign in with GitHub")
        );
    }

    #[test]
    fn only_a_loopback_stand_in_skips_the_real_browser() {
        assert!(loopback("http://127.0.0.1:51234"));
        assert!(loopback("http://localhost:8787"));
        assert!(!loopback(
            "https://oya-factory-account-dev.mk-c73.workers.dev"
        ));
        assert!(!loopback("http://127.0.0.1.example.com"));
    }

    #[tokio::test]
    async fn settings_hears_signed_out_or_unreachable_rather_than_an_empty_team_list() {
        assert_eq!(
            teams_at("http://127.0.0.1:1", None).await["state"],
            "signed-out"
        );
        assert_eq!(
            teams_at("http://127.0.0.1:1", Some("oyf_member".into())).await["state"],
            "unreachable"
        );
    }
}
