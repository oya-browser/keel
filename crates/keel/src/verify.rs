//! Checking whether the repository actually still works.
//!
//! An agent reporting "done" is an assertion, not evidence. Research on agentic coding is blunt
//! about this: self-verification is close to worthless, and the cheapest gate that genuinely works
//! is running the project's own checks and reading the exit code.
//!
//! So Keel runs them itself after every turn. The agent does not get to grade its own work.

mod owned;
#[cfg(test)]
mod owned_tests;
use crate::lock::Locked;
use crate::signals::Leads;
use axum::response::sse::{Event, Sse};
use camino::Utf8Path;
pub(crate) use owned::check_owned;
use serde::Serialize;
use std::convert::Infallible;
use std::process::Stdio;
use tokio::process::Command;
use tokio_stream::wrappers::ReceiverStream;

use crate::serve::Checkout;

/// How this repository proves itself.
#[derive(Debug, Clone, Serialize)]
pub struct Check {
    /// Shown to the user, and run through the shell.
    pub command: String,
    /// Why Keel picked it.
    pub source: &'static str,
    /// Where to run it, relative to the opened folder. Empty is the folder itself.
    ///
    /// Every probe here used to be `root.join(...)`, so a workspace holding `backend/` and
    /// `frontend/` — each with its own tests — detected nothing, the gate never ran, and
    /// auto-commit committed the agent's work ungated. `dev.rs` learned this lesson; this had not.
    #[serde(default)]
    pub dir: String,
}

/// Work out how to verify a repository, in order of how much the project itself has decided.
///
/// A `check` target in a Makefile is the project stating its own gate, so it wins. Otherwise the
/// package scripts, then the language default. Guessing beyond that would run something the author
/// never meant as a gate.
pub fn detect(root: &Utf8Path) -> Option<Check> {
    if let Ok(makefile) = std::fs::read_to_string(root.join("Makefile"))
        && makefile.lines().any(|l| l.starts_with("check:"))
    {
        return Some(Check {
            command: "make check".into(),
            source: "the `check` target in your Makefile",
            dir: String::new(),
        });
    }

    // A justfile is the same statement as a Makefile, made by people who did not want make.
    if let Ok(justfile) = std::fs::read_to_string(root.join("justfile"))
        .or_else(|_| std::fs::read_to_string(root.join("Justfile")))
        && justfile.lines().any(|l| l.starts_with("check:"))
    {
        return Some(Check {
            command: "just check".into(),
            source: "the `check` recipe in your justfile",
            dir: String::new(),
        });
    }

    if let Ok(text) = std::fs::read_to_string(root.join("package.json"))
        && let Ok(json) = serde_json::from_str::<serde_json::Value>(&text)
    {
        let scripts = json.get("scripts").cloned().unwrap_or_default();
        let has = |k: &str| scripts.get(k).is_some();
        // The lockfile names the package manager. Running `npm run` in a pnpm workspace works
        // until a script uses a workspace protocol and then does not, which is a confusing way to
        // find out that Keel guessed.
        let runner = format!("{} run", crate::prepare::runner(root, root));

        // A `check` script is the project naming its own gate, the same as a Makefile target.
        if has("check") {
            return Some(Check {
                command: format!("{runner} check"),
                source: "the `check` script in your package.json",
                dir: String::new(),
            });
        }

        let mut parts = Vec::new();
        if has("typecheck") {
            parts.push(format!("{runner} typecheck"));
        }
        if has("lint") {
            parts.push(format!("{runner} lint"));
        }
        if has("test") {
            // `bun run test` and `bun test` differ; the script is what the author wrote.
            parts.push(format!("{runner} test"));
        }
        if !parts.is_empty() {
            return Some(Check {
                command: parts.join(" && "),
                source: "the scripts in your package.json",
                dir: String::new(),
            });
        }
    }

    if root.join("Cargo.toml").exists() {
        return Some(Check {
            command: "cargo test".into(),
            source: "this being a Cargo project",
            dir: String::new(),
        });
    }

    // Python only when there is something to run: `pytest` with no tests exits 5, and a gate that
    // fails because the project has no tests reports the wrong thing every turn.
    let has_tests = root.join("tests").is_dir() || root.join("test").is_dir();
    if has_tests
        && (root.join("pyproject.toml").exists()
            || root.join("pytest.ini").exists()
            || root.join("setup.cfg").exists())
    {
        let command = if root.join("uv.lock").exists() {
            "uv run pytest -q"
        } else if root.join("poetry.lock").exists() {
            "poetry run pytest -q"
        } else {
            "pytest -q"
        };
        return Some(Check {
            command: command.into(),
            source: "the tests in this Python project",
            dir: String::new(),
        });
    }

    if root.join("go.mod").exists() {
        return Some(Check {
            command: "go test ./...".into(),
            source: "this being a Go module",
            dir: String::new(),
        });
    }

    None
}

/// One diagnostic, located in a file.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Problem {
    pub file: String,
    pub line: u32,
    pub col: u32,
    /// `error` or `warning`.
    pub severity: &'static str,
    pub message: String,
}

/// Pull a diagnostic out of one line of tool output.
///
/// Three shapes cover the toolchains this IDE targets, and they are matched by structure rather
/// than by asking each tool for JSON — `make check` chains several tools together and the output
/// arrives interleaved, so the parser has to work on whatever comes past.
pub fn parse_problem(line: &str) -> Option<Problem> {
    let trimmed = line.trim();

    // tsc:  src/index.ts(12,5): error TS2307: Cannot find module 'x'.
    if let Some((path, rest)) = trimmed.split_once('(')
        && let Some((pos, tail)) = rest.split_once("): ")
        && let Some((l, c)) = pos.split_once(',')
        && let (Ok(line_no), Ok(col)) = (l.trim().parse(), c.trim().parse())
    {
        let severity = if tail.starts_with("warning") {
            "warning"
        } else {
            "error"
        };
        return Some(Problem {
            file: path.trim().to_string(),
            line: line_no,
            col,
            severity,
            message: tail.trim().to_string(),
        });
    }

    // rustc/cargo:  --> crates/keel/src/main.rs:42:9
    if let Some(loc) = trimmed.strip_prefix("--> ") {
        let mut parts = loc.rsplitn(3, ':');
        if let (Some(c), Some(l), Some(path)) = (parts.next(), parts.next(), parts.next())
            && let (Ok(line_no), Ok(col)) = (l.parse(), c.parse())
        {
            return Some(Problem {
                file: path.to_string(),
                line: line_no,
                col,
                severity: "error",
                message: String::new(), // filled from the preceding error line
            });
        }
    }

    // eslint/gcc style:  src/x.ts:12:5: error: message
    let mut parts = trimmed.splitn(4, ':');
    if let (Some(path), Some(l), Some(c), Some(rest)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
        && let (Ok(line_no), Ok(col)) = (l.trim().parse::<u32>(), c.trim().parse::<u32>())
        && looks_like_a_file(path)
    {
        let rest = rest.trim();
        let severity = if rest.starts_with("warning") {
            "warning"
        } else {
            "error"
        };
        return Some(Problem {
            file: path.trim().to_string(),
            line: line_no,
            col,
            severity,
            message: rest
                .trim_start_matches("error:")
                .trim_start_matches("warning:")
                .trim()
                .to_string(),
        });
    }

    None
}

/// Whether this is a path rather than the left-hand side of something that merely has colons in
/// it, like a timestamp.
///
/// It used to require a `/`, which is wrong for a file at the top of its own project — `app.ts:3:1`
/// from a tool run inside `frontend/`. That was survivable while every gate ran at the repository
/// root and most paths had a directory in them; in a folder of projects it silently dropped the
/// problems of whichever half keeps its sources at the top.
fn looks_like_a_file(path: &str) -> bool {
    if path.contains('/') {
        return true;
    }
    // An extension, and a name in front of it: `app.ts` yes, `12` no, `1.5` no.
    match path.trim().rsplit_once('.') {
        Some((name, ext)) => {
            !name.is_empty()
                && !name.chars().all(|c| c.is_ascii_digit())
                && (1..=5).contains(&ext.len())
                && ext.chars().all(|c| c.is_ascii_alphanumeric())
                && ext.chars().any(|c| c.is_ascii_alphabetic())
        }
        None => false,
    }
}

/// Report which check would run, without running it.
pub async fn plan(Checkout(repo): Checkout) -> axum::Json<Option<Check>> {
    // A walk of the checkout's manifests: off the executor.
    axum::Json(crate::serve::blocking(move || detect(&repo), None).await)
}

/// Every check this folder has: the project's own, or one per repository it holds.
///
/// The root wins when it declares one — a workspace with a Makefile that runs both halves is the
/// project stating its own gate, exactly as `detect` treats it. Only when the root says nothing
/// does each repository answer for itself, and then all of them run.
pub fn detect_all(root: &Utf8Path) -> Vec<Check> {
    if let Some(check) = detect(root) {
        return vec![check];
    }
    let mut out = Vec::new();
    for found in crate::gitroots::find(root) {
        if found.dir.is_empty() {
            continue;
        }
        if let Some(mut check) = detect(&root.join(&found.dir)) {
            check.dir = found.dir.clone();
            out.push(check);
        }
    }
    out
}

/// Install what these checks need and the computer does not have: their runners, and in a trusted
/// project its packages. Once each: a check runs after every turn, and a download that cannot
/// work must not be tried after each. Not Apple's tools, which open a window nobody asked for.
///
/// `asked` is a person pressing Run checks: they have asked for what the project's own command
/// needs, trusted or not, and a second press is a second try.
fn have_what_they_need(
    root: &Utf8Path,
    checks: &[Check],
    asked: bool,
    doing: impl Fn(String),
    stopped: impl Fn() -> bool,
) {
    static TRIED: std::sync::Mutex<std::collections::BTreeSet<String>> =
        std::sync::Mutex::new(std::collections::BTreeSet::new());
    // Once a press as well: repositories side by side that need the same missing tool.
    let now = std::cell::RefCell::new(std::collections::BTreeSet::new());
    let first = |what: &str| {
        !stopped()
            && now.borrow_mut().insert(what.to_string())
            && (TRIED.locked().insert(what.to_string()) || asked)
    };
    let packages_too = may_install_packages(root, asked);
    for check in checks {
        let dir = root.join(&check.dir);
        for tool in crate::prepare::needs(&dir, &check.command) {
            if tool != "make" && crate::install::missing(tool).is_some() && first(tool) {
                let who = crate::install::for_program(tool).map_or(tool, |i| i.who);
                doing(format!("Installing {who}…"));
                let _ = crate::install::run(tool, |_| {}, &stopped);
            }
        }
        if !packages_too {
            continue;
        }
        for packages in crate::prepare::all_packages(root, &dir, &check.command) {
            if crate::prepare::ignored(&packages.dir) && first(packages.dir.as_str()) {
                doing("Installing this project's packages…".into());
                let _ = crate::install::packages(&packages, |_| {}, &stopped);
            }
        }
    }
}

/// Whether a check may install the project's packages first: in a trusted project, or when a
/// person pressed the button that runs it.
fn may_install_packages(root: &Utf8Path, asked: bool) -> bool {
    asked || crate::permissions::trusted(crate::dev::project_of(root))
}

/// What to do about the packages a failed check did not have, or `None` when it had them all.
async fn still_missing(root: &Utf8Path, check: &Check) -> Option<String> {
    let (root, check) = (root.to_owned(), check.clone());
    let look = move || {
        let all = crate::prepare::all_packages(&root, &root.join(&check.dir), &check.command);
        let runs: Vec<String> = all
            .iter()
            .map(|p| match p.dir.strip_prefix(&root) {
                Ok(at) if !at.as_str().is_empty() => format!("`{}` in `{at}`", p.command),
                _ => format!("`{}`", p.command),
            })
            .collect();
        (!runs.is_empty()).then(|| {
            format!(
                "This project's packages aren't installed. Run {}, or trust the project and they \
                 are installed before each check.",
                runs.join(" and ")
            )
        })
    };
    crate::serve::blocking(look, None).await
}

/// `have_what_they_need`, off the executor and ended by `cancelled`. False when it was.
async fn made_ready(
    root: &Utf8Path,
    checks: &[Check],
    asked: bool,
    sink: &mut impl FnMut(GateEvent),
    cancelled: &impl Fn() -> bool,
) -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    let (said, mut heard) = tokio::sync::mpsc::unbounded_channel();
    let mut ready = {
        let (root, checks, stop) = (root.to_owned(), checks.to_vec(), stop.clone());
        tokio::task::spawn_blocking(move || {
            let doing = |what| drop(said.send(what));
            have_what_they_need(&root, &checks, asked, doing, || {
                stop.load(Ordering::Relaxed)
            });
        })
    };
    loop {
        tokio::select! {
            biased;
            Some(doing) = heard.recv() => sink(GateEvent::Installing(doing)),
            _ = &mut ready => return !stop.load(Ordering::Relaxed),
            _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                if cancelled() {
                    stop.store(true, Ordering::Relaxed);
                }
            }
        }
    }
}

/// A POSIX shell's exit status for a command it could not find.
const NOT_FOUND: i32 = 127;

/// What a check that could not start says: a red verdict with no reason read as the project's
/// tests failing, when the runner it names (`pnpm`, most often) is not installed for the app.
fn not_found(command: &str) -> Problem {
    let program = command.split_whitespace().next().unwrap_or(command);
    Problem {
        file: String::new(),
        line: 0,
        col: 0,
        severity: "error",
        message: format!(
            "`{program}` was not found, so `{command}` could not run. Install it, or add a \
             `check` target to your Makefile that runs what you use."
        ),
    }
}

/// One thing the gate said while it ran.
pub enum GateEvent {
    /// No check could be found; the string says what to add.
    None(String),
    /// A check is starting: the command, prefixed by its directory in a workspace.
    Start(String),
    /// Something the checks need is being installed first, in words.
    Installing(String),
    Problem(Problem),
    Fatal(String),
}

/// What the gate came to.
pub struct Verdict {
    /// `passed`, `failed`, `none`, or `aborted` when the tree stopped being the caller's mid-run.
    pub status: &'static str,
    pub command: String,
    pub problems: Vec<Problem>,
}

/// Run every check the checkout declares, in turn, and say what they came to.
///
/// One verdict carrying the worst code, so a green frontend cannot hide a red backend. `cancelled`
/// is asked once a second while a check runs; the moment it answers yes the check's whole process
/// group is ended — the gate's, never the agent's — and the verdict is `aborted`.
pub async fn run_all(
    root: &Utf8Path,
    sink: impl FnMut(GateEvent),
    cancelled: impl Fn() -> bool,
) -> Verdict {
    // no-blocking: only delegates; `run_within` walks on its own thread and awaits the children.
    run_within(root, sink, cancelled, GATE_CEILING, false).await
}

/// `run_all` for a person who pressed the button, which also asks for the packages it needs.
pub async fn run_asked(
    root: &Utf8Path,
    sink: impl FnMut(GateEvent),
    cancelled: impl Fn() -> bool,
) -> Verdict {
    // no-blocking: only delegates, as `run_all` does.
    run_within(root, sink, cancelled, GATE_CEILING, true).await
}

/// How long the checks may run in all before they are ended, however many there are. A suite that
/// is still running after this has hung, and a gate with no end holds the lane's tree claim and
/// its spinner for as long as it hangs. Ten minutes is past a full suite and short enough that a
/// hang is seen while the person is still at the turn.
pub const GATE_CEILING: std::time::Duration = std::time::Duration::from_secs(600);

/// `run_all` with the ceiling named, so a test can reach it without waiting ten minutes.
async fn run_within(
    root: &Utf8Path,
    mut sink: impl FnMut(GateEvent),
    cancelled: impl Fn() -> bool,
    ceiling: std::time::Duration,
    asked: bool,
) -> Verdict {
    // no-blocking: the walk is on its own thread, and the rest is a child process awaited.
    let checks = {
        let root = root.to_owned();
        tokio::task::spawn_blocking(move || detect_all(&root))
            .await
            .unwrap_or_default()
    };
    if checks.is_empty() {
        let why = "No check command found. Add a `check` target to your Makefile, or \
                   typecheck/test scripts to package.json."
            .to_string();
        sink(GateEvent::None(why.clone()));
        return Verdict {
            status: "none",
            command: why,
            problems: Vec::new(),
        };
    }

    if !made_ready(root, &checks, asked, &mut sink, &cancelled).await {
        let commands: Vec<_> = checks.iter().map(|c| c.command.as_str()).collect();
        return Verdict {
            status: "aborted",
            command: commands.join(", "),
            problems: Vec::new(),
        };
    }
    // After the runners: a download is not the checks taking long.
    let deadline = std::time::Instant::now() + ceiling;
    let mut worst = 0;
    let mut problems = Vec::new();
    let mut ran = Vec::new();
    for check in &checks {
        let where_ = if check.dir.is_empty() {
            check.command.clone()
        } else {
            format!("{} · {}", check.dir, check.command)
        };
        sink(GateEvent::Start(where_.clone()));
        ran.push(where_);

        // Through a shell, because the detected command is a pipeline of the project's own
        // scripts. Its own process group, so aborting it takes the whole pipeline.
        let dir = root.join(&check.dir);
        let command = {
            let (dir, command) = (dir.clone(), check.command.clone());
            let run = move || crate::prepare::runnable(&dir, &command);
            crate::serve::blocking(run, check.command.clone()).await
        };
        let mut cmd = Command::new(crate::path::posix_shell());
        cmd.arg("-c")
            .arg(&command)
            .current_dir(&dir)
            // A repository's own settings can have pnpm install packages before any script, which
            // would be an install nobody decided on. Both names: pnpm changed the prefix.
            .env("npm_config_verify_deps_before_run", "false")
            .env("pnpm_config_verify_deps_before_run", "false")
            // Nothing to read from. The gate inherited the daemon's stdin, so a check that asks
            // a question — a prompt, a confirmation, a login — blocked forever with the gate
            // stuck on "running" and no way to end it. There is nobody to answer it here.
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .lead_group();

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                sink(GateEvent::Fatal(e.to_string()));
                return Verdict {
                    status: "none",
                    command: e.to_string(),
                    problems,
                };
            }
        };
        let pid = child.id().unwrap_or(0);
        // Known to the parent-death path for as long as it runs: a check is somebody's whole
        // test suite, and it outlived the app when the app went away mid-run.
        running().locked().insert(pid);
        let _registered = Registered(pid);

        let (out, err) = (child.stdout.take(), child.stderr.take());
        let scans = async { tokio::join!(scan_pipe(out, &check.dir), scan_pipe(err, &check.dir)) };
        let mut aborted = false;
        let mut timed_out = false;
        let waited = async {
            loop {
                tokio::select! {
                    status = child.wait() => {
                        break status.map(|s| s.code().unwrap_or(-1)).unwrap_or(-1);
                    }
                    _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                        if !aborted {
                            timed_out = std::time::Instant::now() >= deadline;
                            aborted = timed_out || cancelled();
                            if aborted {
                                crate::signals::end_tree(pid);
                            }
                        }
                    }
                }
            }
        };
        let ((from_out, from_err), code) = tokio::join!(scans, waited);
        for p in from_out.into_iter().chain(from_err) {
            sink(GateEvent::Problem(p.clone()));
            problems.push(p);
        }
        if aborted {
            let mut command = ran.join(", ");
            if timed_out {
                command.push_str(&format!(
                    " (stopped: ran past the {}-second ceiling)",
                    ceiling.as_secs()
                ));
            }
            return Verdict {
                status: "aborted",
                command,
                problems,
            };
        }
        if code == NOT_FOUND {
            let p = not_found(&check.command);
            sink(GateEvent::Problem(p.clone()));
            problems.push(p);
        }
        // First, because everything the compiler says about it follows from this.
        if code != 0
            && let Some(message) = still_missing(root, check).await
        {
            let p = Problem {
                file: String::new(),
                line: 0,
                col: 0,
                severity: "error",
                message,
            };
            sink(GateEvent::Problem(p.clone()));
            problems.insert(0, p);
        }
        if code != 0 && worst == 0 {
            worst = code;
        }
    }

    Verdict {
        status: if worst == 0 { "passed" } else { "failed" },
        command: ran.join(", "),
        problems,
    }
}

/// `?lane=` names the lane whose last turn the verdict belongs to, when the button is pressed
/// on one; the verdict then lands on that turn as a fact as well as on this stream.
#[derive(serde::Deserialize)]
pub struct RunQuery {
    pub lane: Option<String>,
}

/// Run the check and stream its output — the "Run checks" button.
fn running() -> &'static std::sync::Mutex<std::collections::HashSet<u32>> {
    static R: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<u32>>> =
        std::sync::OnceLock::new();
    R.get_or_init(Default::default)
}

/// Forgets a check's group when its run ends, however it ends.
struct Registered(u32);

impl Drop for Registered {
    fn drop(&mut self) {
        running().locked().remove(&self.0);
    }
}

/// End every check that is running. Called when the daemon is about to exit with its app.
pub fn stop_all() {
    for pid in running().locked().iter().copied().filter(|p| *p != 0) {
        crate::signals::group(pid, crate::signals::KILL);
    }
}

pub async fn run(
    axum::extract::State(state): axum::extract::State<std::sync::Arc<crate::serve::AppState>>,
    Checkout(repo): Checkout,
    axum::extract::Query(query): axum::extract::Query<RunQuery>,
) -> Sse<ReceiverStream<Result<Event, Infallible>>> {
    // no-blocking: everything runs in the spawned task, through `run_all`, whose detection is in
    // spawn_blocking and whose checks are awaited child processes.
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(256);

    tokio::spawn(async move {
        // Events are relayed as they happen: the sink is synchronous, so it hands each one to a
        // task that does the awaiting. The sink owns the sender and goes with the run, which is
        // what ends the relay; `done` waits for it so nothing arrives after.
        let (relay, mut relayed) = tokio::sync::mpsc::unbounded_channel::<Event>();
        let forward = {
            let tx = tx.clone();
            tokio::spawn(async move {
                while let Some(e) = relayed.recv().await {
                    if tx.send(Ok(e)).await.is_err() {
                        return;
                    }
                }
            })
        };
        let result = check_owned(
            state,
            repo,
            query.lane,
            None,
            move |event| {
                let e = match event {
                    GateEvent::None(why) => Event::default().event("none").data(why),
                    GateEvent::Installing(cmd) | GateEvent::Start(cmd) => {
                        Event::default().event("start").data(cmd)
                    }
                    GateEvent::Problem(p) => match serde_json::to_string(&p) {
                        Ok(json) => Event::default().event("problem").data(json),
                        Err(_) => return,
                    },
                    GateEvent::Fatal(why) => Event::default().event("fatal").data(why),
                };
                let _ = relay.send(e);
            },
            // The person's window went away — closed, reloaded, timed out — and nobody is
            // watching this run any more. `|| false` left three `sleep 301` suites running.
            {
                let tx = tx.clone();
                move || tx.is_closed()
            },
        )
        .await;
        let _ = forward.await;
        match result {
            Ok(check) => {
                if let Ok(body) = serde_json::to_string(&check) {
                    let _ = tx
                        .send(Ok(Event::default().event("evidence").data(body)))
                        .await;
                }
                if check.status != "none" {
                    let code = if check.status == "passed" { 0 } else { 1 };
                    let _ = tx
                        .send(Ok(Event::default().event("done").data(code.to_string())))
                        .await;
                }
            }
            Err(error) => {
                let _ = tx
                    .send(Ok(Event::default().event("fatal").data(error)))
                    .await;
                let _ = tx.send(Ok(Event::default().event("done").data("1"))).await;
            }
        }
    });

    Sse::new(ReceiverStream::new(rx))
}

/// Read a pipe line by line and keep every line that locates a problem.
///
/// Cargo prints the message on one line and the location on the next, so the last message seen is
/// carried forward to fill an otherwise-empty location.
async fn scan_pipe<R: tokio::io::AsyncRead + Unpin>(pipe: Option<R>, dir: &str) -> Vec<Problem> {
    use tokio::io::{AsyncBufReadExt, BufReader};

    let mut found = Vec::new();
    let Some(pipe) = pipe else { return found };
    let mut lines = BufReader::new(pipe).lines();
    let mut last_message = String::new();

    loop {
        let line = match crate::lines::next(&mut lines).await {
            crate::lines::Next::Line(line) => line,
            crate::lines::Next::Skipped => continue,
            crate::lines::Next::Done => break,
        };
        let trimmed = line.trim();
        if trimmed.starts_with("error") || trimmed.starts_with("warning") {
            last_message = trimmed.to_string();
        }

        if let Some(mut p) = parse_problem(&line) {
            if p.message.is_empty() {
                p.message = std::mem::take(&mut last_message);
            }
            // A problem in a workspace has to say which repository it is in, or clicking it opens
            // a path that does not exist from where the person is looking.
            //
            // Defensively, because tools disagree about what they print: some paths are relative
            // to the directory the command ran in, some are already relative to the repository,
            // and some are absolute. Prefixing blindly produced `frontend/frontend/app.ts`.
            if !dir.is_empty()
                && !p.file.starts_with('/')
                && !p.file.starts_with(&format!("{dir}/"))
            {
                p.file = format!("{dir}/{}", p.file);
            }
            found.push(p);
        }
    }
    found
}

#[cfg(test)]
mod workspace_tests {
    use super::*;
    use camino::Utf8PathBuf;

    fn tmp(name: &str) -> Utf8PathBuf {
        let dir = Utf8PathBuf::from_path_buf(std::env::temp_dir())
            .unwrap()
            .join(format!("keel-gate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn repo_with(at: &Utf8Path, file: &str, body: &str) {
        std::fs::create_dir_all(at).unwrap();
        std::fs::write(at.join(file), body).unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.email", "t@e.com"],
            vec!["config", "user.name", "t"],
        ] {
            std::process::Command::new("git")
                .current_dir(at)
                .args(args)
                .output()
                .unwrap();
        }
    }

    /// The hole this closes: every probe was `root.join(...)`, so a folder holding two projects
    /// detected nothing, the gate never ran, and auto-commit committed the agent's work ungated.
    #[test]
    fn each_repository_in_a_workspace_gets_its_own_gate() {
        let root = tmp("workspace");
        repo_with(&root.join("backend"), "Makefile", "check:\n\techo ok\n");
        repo_with(
            &root.join("frontend"),
            "package.json",
            r#"{"scripts":{"test":"echo ok"}}"#,
        );

        let checks = detect_all(&root);
        assert_eq!(checks.len(), 2, "one gate per repository, not none");
        let dirs: Vec<_> = checks.iter().map(|c| c.dir.as_str()).collect();
        assert_eq!(dirs, ["backend", "frontend"]);
        assert_eq!(checks[0].command, "make check");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A workspace whose root declares its own gate is the project stating it, and that wins —
    /// the same rule `detect` has always followed, and the same one `dev::detect` follows.
    #[test]
    fn a_gate_at_the_root_still_wins() {
        let root = tmp("rootwins");
        std::fs::write(root.join("Makefile"), "check:\n\techo both\n").unwrap();
        repo_with(&root.join("backend"), "Makefile", "check:\n\techo be\n");

        let checks = detect_all(&root);
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].command, "make check");
        assert_eq!(
            checks[0].dir, "",
            "run at the root, which is what it describes"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A tool run inside a sub-project prints a path with no directory in it, and requiring a `/`
    /// dropped every one of those problems on the floor.
    #[test]
    fn a_file_at_the_top_of_its_project_is_still_a_problem() {
        let p = parse_problem("app.ts:3:1: error: something is wrong").expect("a problem");
        assert_eq!(p.file, "app.ts");
        assert_eq!((p.line, p.col), (3, 1));
    }

    /// And the reason the `/` was there: things with colons that are not files.
    #[test]
    fn a_timestamp_is_not_a_problem() {
        assert!(parse_problem("12:34:56 building…").is_none());
        assert!(parse_problem("make: *** [check] Error 1").is_none());
        assert!(parse_problem("warning: 3 targets:1:1 skipped").is_none());
    }

    /// And an ordinary project is untouched.
    #[test]
    fn one_project_detects_exactly_one_gate() {
        let root = tmp("single");
        std::fs::write(root.join("Makefile"), "check:\n\techo ok\n").unwrap();
        let checks = detect_all(&root);
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].dir, "");
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use camino::Utf8PathBuf;
    use tempfile::TempDir;

    fn repo(files: &[(&str, &str)]) -> (TempDir, Utf8PathBuf) {
        let dir = TempDir::new().expect("tempdir");
        let root = Utf8PathBuf::from_path_buf(dir.path().to_path_buf()).expect("utf8");
        for (p, body) in files {
            std::fs::write(root.join(p), body).expect("write");
        }
        (dir, root)
    }

    /// The gate after a turn is nobody's press, so it leaves an untrusted project's packages.
    #[test]
    fn pressing_run_checks_is_what_installs_an_untrusted_projects_packages() {
        let (_dir, root) = repo(&[]);
        assert!(!may_install_packages(&root, false));
        assert!(may_install_packages(&root, true));
    }

    /// Every gate a project can already be stating, so Keel stops reporting "no check command" at
    /// a repository that has one under a name it did not know.
    #[test]
    fn a_project_that_declares_a_gate_is_believed() {
        let (_d, just) = repo(&[("justfile", "check:\n\tcargo test\n")]);
        assert_eq!(detect(&just).unwrap().command, "just check");

        let (_d, script) = repo(&[("package.json", r#"{"scripts":{"check":"tsc && vitest"}}"#)]);
        assert_eq!(detect(&script).unwrap().command, "npm run check");

        let (_d, pnpm) = repo(&[
            ("package.json", r#"{"scripts":{"check":"turbo check"}}"#),
            ("pnpm-lock.yaml", ""),
        ]);
        assert_eq!(detect(&pnpm).unwrap().command, "pnpm run check");

        let (_d, yarn) = repo(&[
            ("package.json", r#"{"scripts":{"test":"jest"}}"#),
            ("yarn.lock", ""),
        ]);
        assert_eq!(detect(&yarn).unwrap().command, "yarn run test");

        let (_d, go) = repo(&[("go.mod", "module x\n")]);
        assert_eq!(detect(&go).unwrap().command, "go test ./...");
    }

    /// Python needs tests to exist before running pytest is a gate rather than an error: with no
    /// tests collected it exits 5, which would fail every turn for a reason nobody caused.
    #[test]
    fn python_is_a_gate_only_when_there_is_something_to_run() {
        let (_d, bare) = repo(&[("pyproject.toml", "[project]\nname='x'\n")]);
        assert!(detect(&bare).is_none());

        let (_d2, root) = repo(&[("pyproject.toml", "[project]\nname='x'\n")]);
        std::fs::create_dir(root.join("tests")).unwrap();
        assert_eq!(detect(&root).unwrap().command, "pytest -q");

        std::fs::write(root.join("uv.lock"), "").unwrap();
        assert_eq!(detect(&root).unwrap().command, "uv run pytest -q");
    }

    #[test]
    fn reads_a_typescript_diagnostic() {
        let p =
            parse_problem("src/index.test.ts(1,30): error TS2307: Cannot find module 'bun:test'.")
                .expect("parsed");
        assert_eq!(p.file, "src/index.test.ts");
        assert_eq!((p.line, p.col), (1, 30));
        assert_eq!(p.severity, "error");
        assert!(p.message.contains("TS2307"));
    }

    #[test]
    fn reads_a_rust_location() {
        let p = parse_problem("  --> crates/keel/src/main.rs:42:9").expect("parsed");
        assert_eq!(p.file, "crates/keel/src/main.rs");
        assert_eq!((p.line, p.col), (42, 9));
        // The message arrives on the preceding line and is filled in by the scanner.
        assert!(p.message.is_empty());
    }

    #[test]
    fn reads_a_colon_style_diagnostic() {
        let p = parse_problem("src/app.ts:10:4: warning: unused variable").expect("parsed");
        assert_eq!(p.file, "src/app.ts");
        assert_eq!(p.severity, "warning");
        assert_eq!(p.message, "unused variable");
    }

    #[test]
    fn ordinary_output_is_not_mistaken_for_a_diagnostic() {
        assert!(parse_problem("Ran 3 tests across 1 file. [64.00ms]").is_none());
        assert!(parse_problem("$ tsc --noEmit").is_none());
        assert!(parse_problem(" 3 pass").is_none());
        assert!(parse_problem("").is_none());
    }

    #[test]
    fn a_makefile_check_target_wins() {
        // The project stating its own gate beats anything Keel would infer.
        let (_d, root) = repo(&[
            ("Makefile", "check: fmt lint test\n"),
            ("Cargo.toml", "[package]\nname=\"x\"\n"),
        ]);
        assert_eq!(detect(&root).unwrap().command, "make check");
    }

    #[test]
    fn package_scripts_are_chained_in_order() {
        let (_d, root) = repo(&[(
            "package.json",
            r#"{"scripts":{"test":"bun test","typecheck":"tsc --noEmit"}}"#,
        )]);
        assert_eq!(
            detect(&root).unwrap().command,
            "npm run typecheck && npm run test"
        );
    }

    #[test]
    fn a_bun_lockfile_selects_bun() {
        let (_d, root) = repo(&[
            ("package.json", r#"{"scripts":{"test":"bun test"}}"#),
            ("bun.lock", ""),
        ]);
        assert_eq!(detect(&root).unwrap().command, "bun run test");
    }

    #[test]
    fn a_cargo_project_falls_back_to_cargo_test() {
        let (_d, root) = repo(&[("Cargo.toml", "[package]\nname=\"x\"\n")]);
        assert_eq!(detect(&root).unwrap().command, "cargo test");
    }

    #[test]
    fn a_repository_with_no_gate_says_so_rather_than_guessing() {
        let (_d, root) = repo(&[("README.md", "hi")]);
        assert!(detect(&root).is_none());
    }

    /// A hung check used to hold the gate, and the lane's tree, for as long as it hung. Past the
    /// ceiling it is ended and the verdict says why, in the shape Stop already uses.
    #[tokio::test]
    async fn a_gate_past_its_ceiling_ends_its_checks() {
        let (_d, root) = repo(&[("Makefile", "check:\n\tsleep 30\n")]);
        let started = std::time::Instant::now();
        let verdict = run_within(
            &root,
            |_| {},
            || false,
            std::time::Duration::from_millis(300),
            false,
        )
        .await;
        assert_eq!(verdict.status, "aborted");
        assert!(verdict.command.contains("ceiling"), "{}", verdict.command);
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
    }

    #[test]
    fn a_check_whose_runner_is_missing_says_which() {
        let code = std::process::Command::new(crate::path::posix_shell())
            .args(["-c", "no-such-runner-xyz run test"])
            .output()
            .unwrap()
            .status
            .code();
        assert_eq!(code, Some(NOT_FOUND), "the shell's own word for it");
        let p = not_found("pnpm run lint && pnpm run test");
        assert_eq!(p.message.split('`').nth(1), Some("pnpm"));
        assert_eq!(p.severity, "error");
    }
}
