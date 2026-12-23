//! Installing a missing agent CLI: the one place that answers, per agent and per OS, how.
//!
//! Keel's people mostly arrive from hosted builders and do not know what a CLI is, so "Claude Code
//! is not installed — go and install it" is the end of their first run. Every lane that needs an
//! agent asks here first, in chat and in the terminal alike, and the vendor's own installer runs
//! with no click: the command is fixed text in Keel, nothing in a repository can change it, so a
//! project's trust adds no safety to it (the person decided this on 2026-11-08).

use crate::lock::Locked;
use crate::signals::Leads;
use std::collections::BTreeSet;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

pub mod owned;

/// The longest installer command shown as it is; past this it is named rather than echoed.
const SHOWN: usize = 160;

/// How often an install, or a wait for one, looks at whether its caller stopped it.
const POLL: Duration = Duration::from_millis(200);

/// How long a vendor installer may run. Each one downloads a single binary; ten minutes is a slow
/// connection, and past it the install is not going to finish while anyone is watching.
const CEILING: Duration = Duration::from_secs(10 * 60);

/// Apple's tools are hundreds of megabytes through Software Update, and a new Mac's first download
/// is commonly past ten minutes.
const APPLE_CEILING: Duration = Duration::from_secs(45 * 60);

/// How long a program may take to answer `--version`. Slow is not broken: a Mac checks a new
/// program the first time it runs, and that can take longer than this.
const ANSWERS: Duration = Duration::from_secs(8);

/// How long before the one more try a failed install gets.
const AGAIN: Duration = Duration::from_secs(2);

/// How one program is installed on this OS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Installer {
    /// The name a person knows it by.
    pub who: &'static str,
    how: How,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum How {
    /// The vendor's own command, shown before it runs: piping a vendor script into a shell is
    /// reasonable, doing it invisibly is not.
    Vendor(&'static str),
    /// A pinned download of ours.
    Owned(&'static owned::Owned),
    /// A pinned npm package, put in our own folder with whichever npm is on PATH. npm checks it
    /// against its registry's hash.
    Npm(&'static str),
    /// The distribution's own package: Linux's Git, which the .deb and .rpm bring with them and an
    /// AppImage cannot.
    Distribution,
    /// Apple's own tools, behind Apple's own window: only for something the person pressed.
    Apple,
}

/// The runners that npm carries. Each needs Node first.
const NPM: &[(&str, &str, &str)] = &[
    ("pnpm", "pnpm", "pnpm@12.30.1"),
    // Classic, which hands over to the version a newer project carries with it.
    ("yarn", "Yarn", "yarn@1.22.22"),
    ("bun", "Bun", "bun@1.5.0"),
    ("wrangler", "Wrangler", "wrangler@4.176.2"),
];

/// Opens Apple's installer window and waits for the tools to land, or for the window to be
/// closed: `xcode-select --install` itself returns at once. `DEVELOPER_DIR` is ours where the
/// tools are missing, and would answer for them.
const APPLE: &str = r#"unset DEVELOPER_DIR; xcode-select --install >/dev/null 2>&1; echo 'Choose Install in the window macOS opened. If you cannot see it, look behind this one.'; n=0; seen=; while :; do [ -x /Library/Developer/CommandLineTools/usr/bin/make ] && exit 0; if pgrep -qf 'Install Command Line Developer Tools'; then seen=1; elif [ -n "$seen" ]; then echo 'The window was closed before the install finished.'; exit 1; elif [ "$n" -ge 12 ]; then echo 'macOS did not open its installer.'; exit 1; fi; n=$((n+1)); sleep 5; done"#;

/// Said on Linux when Git or curl is missing. Installing either takes the person's password.
const FROM_THE_DISTRIBUTION: &str = "this computer needs git and curl first. Install them with your package manager (on Ubuntu: `sudo apt install git curl`), then try again";

/// The programs Keel downloads itself.
const OWNED: &[(&str, &str, &owned::Owned)] = &[
    // Git first: every lane is a git checkout, and Claude Code on Windows runs its commands in
    // the Git Bash that ships with it.
    ("git", "Git", &owned::GIT),
    ("node", "Node.js", &owned::NODE),
    ("gh", "GitHub CLI", &owned::GH),
];

/// Every agent Keel drives, and its installer on macOS/Linux and on Windows. macOS and Windows are
/// at parity: an agent missing from either column fails `every_agent_installs_on_every_os`.
/// Each is the vendor's native installer, writing under the home directory, so there is no
/// password prompt to get stuck behind; where each lands on Windows is read from its own script
/// and kept on `PATH` by `path::adopt_shell_path`. curl is pinned to HTTPS, so a redirect can
/// never hand a script over plain http.
const TABLE: &[(&str, &str, &str, &str)] = &[
    // (program, who, unix, windows)
    (
        "claude",
        "Claude Code",
        "curl --proto =https --tlsv1.2 -fsSL https://claude.ai/install.sh | bash",
        // %USERPROFILE%\.local\bin
        "irm https://claude.ai/install.ps1 | iex",
    ),
    (
        "codex",
        "Codex",
        "curl --proto =https --tlsv1.2 -fsSL https://chatgpt.com/codex/install.sh | sh",
        // %LOCALAPPDATA%\Programs\OpenAI\Codex\bin
        "irm https://chatgpt.com/codex/install.ps1 | iex",
    ),
    (
        "agy",
        "Antigravity",
        "curl --proto =https --tlsv1.2 -fsSL https://antigravity.google/cli/install.sh | bash",
        // %LOCALAPPDATA%\agy\bin
        "irm https://antigravity.google/cli/install.ps1 | iex",
    ),
    // OpenCode 2. Its vendor ships a shell script and no PowerShell one, so the Windows column is
    // that script's own steps in PowerShell: the newest GitHub release, unpacked into the folder
    // the script uses, once it matches the SHA-256 GitHub records for it. The baseline build is
    // the vendor's for a processor without AVX2 and runs on every other; npm is not asked, because
    // its newest is still OpenCode 1. The vendor publishes no signature for either column.
    (
        "opencode",
        "OpenCode",
        "curl --proto =https --tlsv1.2 -fsSL https://opencode.ai/install | bash",
        // %USERPROFILE%\.opencode\bin
        r#"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $r=Invoke-RestMethod 'https://api.github.com/repos/anomalyco/opencode/releases/latest' -UseBasicParsing; $v=$r.tag_name; if ($v -notmatch '^v2\.\d+\.\d+$') { throw "Oya Factory does not support OpenCode $v yet." }; $a=$r.assets | Where-Object { $_.name -eq 'opencode-windows-x64-baseline.zip' }; if ($a.digest -notmatch '^sha256:[0-9a-f]{64}$') { throw 'The OpenCode release has no checksum.' }; $w=Join-Path $env:TEMP ([guid]::NewGuid()); New-Item -ItemType Directory $w | Out-Null; $z=Join-Path $w 'opencode.zip'; Write-Output "Downloading OpenCode $v"; Invoke-WebRequest "https://github.com/anomalyco/opencode/releases/download/$v/opencode-windows-x64-baseline.zip" -OutFile $z -UseBasicParsing; if ('sha256:' + (Get-FileHash $z -Algorithm SHA256).Hash.ToLower() -ne $a.digest) { Remove-Item -Recurse $w; throw 'The download did not match its checksum.' }; Expand-Archive $z -DestinationPath $w; $b=Join-Path $env:USERPROFILE '.opencode\bin'; New-Item -ItemType Directory -Force $b | Out-Null; Copy-Item (Join-Path $w 'opencode.exe') $b -Force; Remove-Item -Recurse $w; Write-Output 'Installed OpenCode.'"#,
    ),
    // Oya Browser, offered on the browser card when a lane would browse in it and it isn't here.
    // Not a program on PATH: `present` asks Keel's own detection. The current release is read from
    // the update feed it ships (electron-builder's latest*.yml), so no version is pinned here, and
    // the download is checked against the SHA-512 that feed carries before anything is installed.
    // That checksum shares the download's origin, so on macOS the app must also carry Oya's own
    // Developer ID signature (Team 68267DX5UC, notarized) before it is copied into place. The
    // Windows build is unsigned today (no Authenticode block, measured on 1.0.210), so there is
    // nothing to pin there yet; the file name is taken as a leaf inside a fresh temp folder.
    // macOS: the .zip into ~/Applications, where detection looks, with no admin prompt. Windows:
    // the NSIS installer with /S, which registers it under the Uninstall key detection reads.
    (
        "oya",
        "Oya Browser",
        r#"set -e; b=https://oyabrowser.com/downloads; c='curl --proto =https --tlsv1.2 -fsSL'; y=$($c $b/latest-mac.yml); f=$(printf '%s\n' "$y" | sed -n 's/^path: *//p'); h=$(printf '%s\n' "$y" | sed -n 's/^sha512: *//p'); t=$(mktemp -d); echo "Downloading $f"; $c -o "$t/o.zip" "$b/$f"; [ "$(shasum -a 512 -b "$t/o.zip" | cut -d' ' -f1 | xxd -r -p | base64)" = "$h" ] || { echo 'The download did not match its checksum.'; exit 1; }; ditto -x -k "$t/o.zip" "$t/x"; codesign --verify --deep --strict -R='anchor apple generic and certificate leaf[subject.OU] = "68267DX5UC"' "$t/x/Oya Browser.app" || { echo 'The download is not signed by Oya.'; rm -rf "$t"; exit 1; }; mkdir -p "$HOME/Applications"; rm -rf "$HOME/Applications/Oya Browser.app"; ditto "$t/x/Oya Browser.app" "$HOME/Applications/Oya Browser.app"; rm -rf "$t"; echo 'Installed Oya Browser in ~/Applications.'"#,
        r#"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $b='https://oyabrowser.com/downloads'; $m=Join-Path $env:TEMP 'oya-latest.yml'; Invoke-WebRequest "$b/latest.yml" -OutFile $m -UseBasicParsing; $y=Get-Content -Raw $m; Remove-Item $m; $f=[regex]::Match($y,'(?m)^path:\s*(\S+)').Groups[1].Value; $h=[regex]::Match($y,'(?m)^sha512:\s*(\S+)').Groups[1].Value; $w=Join-Path $env:TEMP ([guid]::NewGuid()); New-Item -ItemType Directory $w | Out-Null; $t=Join-Path $w (Split-Path -Leaf $f); Write-Output "Downloading $f"; Invoke-WebRequest "$b/$f" -OutFile $t -UseBasicParsing; $s=[IO.File]::OpenRead($t); $d=[Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash($s)); $s.Close(); if ($d -ne $h) { Remove-Item -Recurse $w; throw 'The download did not match its checksum.' }; $p=Start-Process $t -ArgumentList '/S' -Wait -PassThru; Remove-Item -Recurse $w; if ($p.ExitCode) { exit $p.ExitCode }; Write-Output 'Installed Oya Browser.'"#,
    ),
];
/// The installer for `program` on this OS, whether or not it is installed.
pub fn for_program(program: &str) -> Option<Installer> {
    installer(program, crate::browser::OYA_OFFERED)
}
/// `oya_offered` is whether Oya Browser exists for this OS: where it does not there is no
/// installer for it, rather than the macOS one run on Linux.
fn installer(program: &str, oya_offered: bool) -> Option<Installer> {
    if program == "oya" && !oya_offered {
        return None;
    }
    if let Some((_, who, owned)) = OWNED.iter().find(|(p, ..)| *p == program) {
        if program == "git" && cfg!(target_os = "linux") {
            let how = How::Distribution;
            return Some(Installer { who, how });
        }
        let how = How::Owned(owned);
        return owned.offered().then_some(Installer { who, how });
    }
    if let Some((_, who, package)) = NPM.iter().find(|(p, ..)| *p == program) {
        let how = How::Npm(package);
        return Some(Installer { who, how });
    }
    if program == "make" {
        let who = "Apple's developer tools";
        let how = How::Apple;
        return cfg!(target_os = "macos").then_some(Installer { who, how });
    }
    let (_, who, unix, windows) = TABLE.iter().find(|(p, ..)| *p == program)?;
    let how = How::Vendor(if cfg!(windows) { windows } else { unix });
    Some(Installer { who, how })
}

/// What a lane running `program` needs on the machine, in the order to install it.
pub fn needed(program: &str) -> [&str; 2] {
    ["git", program]
}

/// Whether `program` is here and starts. On PATH is not enough: Apple's `git` is a stub without
/// the developer tools, and an agent installed with npm stops starting when its Node is removed.
fn works(program: &str) -> bool {
    if program == "oya" {
        return crate::browser::oya_installed();
    }
    crate::permissions::usable_on_path(program)
        && (for_program(program).is_none()
            || crate::permissions::find_on_path(program).is_some_and(|path| starts(&path)))
}

/// Whether the program at `path` runs: `false` only when it failed to twice in a row. Remembered
/// for as long as the file is the same one, so a turn costs a look at the file and no process.
fn starts(path: &Path) -> bool {
    type Seen = (PathBuf, u64, Option<SystemTime>);
    static SEEN: Mutex<BTreeSet<Seen>> = Mutex::new(BTreeSet::new());
    let Ok(file) = std::fs::metadata(path) else {
        return false;
    };
    let key = (path.to_path_buf(), file.len(), file.modified().ok());
    if SEEN.locked().contains(&key) {
        return true;
    }
    let works = answers(path) || answers(path);
    if works {
        SEEN.locked().insert(key);
    }
    works
}

/// Ask one program its version. Still running at the end of the wait counts as an answer.
fn answers(path: &Path) -> bool {
    let child = Command::new(path)
        .arg("--version")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .lead_group()
        .spawn();
    let Ok(mut child) = child else {
        return false;
    };
    let _tracked = crate::runtime::Tracked::new(child.id());
    let deadline = Instant::now() + ANSWERS;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => std::thread::sleep(POLL / 10),
            Err(_) => return false,
        }
    }
    crate::signals::end_tree(child.id());
    let _ = child.wait();
    true
}

/// The installer to run when `program` is missing or does not start; `None` when it works or Keel
/// knows none. Blocking: the first look at a program starts it.
pub fn missing(program: &str) -> Option<Installer> {
    let installer = for_program(program)?;
    (!works(program)).then_some(installer)
}

/// Install `program`, each output line handed to `line` as it comes. Blocking: call it from a PTY
/// thread or through `serve::blocking`. `Err` says why, in words.
///
/// `stopped` is asked every poll: Stop, a closed window or a closed tab ends the installer's whole
/// tree within a fifth of a second, rather than leaving a lane busy, or a thread held, for the
/// rest of a ten-minute ceiling.
pub fn run(
    program: &str,
    mut line: impl FnMut(&str),
    stopped: impl Fn() -> bool,
) -> Result<(), String> {
    let Some(installer) = for_program(program) else {
        return Err(format!(
            "Oya Factory has no installer for `{program}` on this system"
        ));
    };
    // npm is Node's, so what npm carries brings Node with it.
    if matches!(installer.how, How::Npm(_)) && missing("node").is_some() {
        run(
            "node",
            &mut line as &mut dyn FnMut(&str),
            &stopped as &dyn Fn() -> bool,
        )?;
    }
    let _one = one_at_a_time(program, &stopped)?;
    if works(program) {
        return Ok(());
    }
    // Every download but npm's is curl's, which most desktops lack: "exited with code 127" said nothing.
    if cfg!(target_os = "linux")
        && (installer.how == How::Distribution
            || !matches!(installer.how, How::Npm(_))
                && crate::permissions::find_on_path("curl").is_none())
    {
        return Err(FROM_THE_DISTRIBUTION.into());
    }
    let mut run = Run {
        who: installer.who,
        line: &mut line,
        stopped: &stopped,
        ceiling: match installer.how {
            How::Apple => APPLE_CEILING,
            _ => CEILING,
        },
    };
    if let Err(why) = attempt(installer.how, &mut run) {
        if why == STOPPED || why == owned::MISMATCH || installer.how == How::Apple {
            return Err(why);
        }
        (run.line)(&format!("{why}. Trying once more."));
        let again = Instant::now() + AGAIN;
        while Instant::now() < again && !stopped() {
            std::thread::sleep(POLL);
        }
        attempt(installer.how, &mut run)?;
    }
    if works(program) {
        return Ok(());
    }
    Err(match crate::permissions::find_on_path(program) {
        Some(path) => format!(
            "the copy at {} doesn't start. Remove it, then try again",
            path.display()
        ),
        None => format!(
            "the {} installer finished, but `{program}` still isn't where Oya Factory looks for it",
            installer.who
        ),
    })
}

/// How long a request waits for Git, inside the window's own 90 seconds.
const REQUEST_WAIT: Duration = Duration::from_secs(75);

/// Git, for a request that cannot do without it. The install goes on when the wait runs out, and
/// the next request joins it.
pub fn git_for_a_request() -> Result<(), String> {
    if missing("git").is_none() {
        return Ok(());
    }
    let (done, wait) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = done.send(run("git", |_| {}, || false));
    });
    match wait.recv_timeout(REQUEST_WAIT) {
        Ok(result) => result.map_err(|why| format!("Couldn't install Git: {why}.")),
        Err(_) => Err("Git is still being installed. Send your message again in a minute.".into()),
    }
}

/// Hold `program`'s install lock. Two lanes opening on a fresh machine would otherwise run one
/// installer twice into the same folder; the second waits here and then finds the program there.
/// A file, because every open project is a daemon of its own; the system lets go of it in a crash.
fn one_at_a_time(program: &str, stopped: &impl Fn() -> bool) -> Result<std::fs::File, String> {
    let lock = crate::permissions::private_lock(&format!("install-{program}.lock"))?;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(_) if stopped() => return Err(STOPPED.into()),
            Err(std::fs::TryLockError::WouldBlock) => std::thread::sleep(POLL),
            Err(std::fs::TryLockError::Error(e)) => return Err(e.to_string()),
        }
    }
}

/// Run one installer once.
fn attempt(how: How, run: &mut Run) -> Result<(), String> {
    match how {
        How::Owned(owned) => owned::install(owned, run),
        How::Npm(package) => run.command(owned::npm(package)?),
        How::Distribution => Err(FROM_THE_DISTRIBUTION.into()),
        How::Apple => run.command(shell(APPLE)),
        How::Vendor(command) => {
            // The command when it is a line a person can read; a long script is named instead.
            (run.line)(&if command.len() <= SHOWN {
                format!("$ {command}")
            } else {
                format!("Running the {} installer…", run.who)
            });
            run.command(shell(command))
        }
    }
}

/// One install under way: whose it is, where its output goes and how it hears Stop.
struct Run<'a> {
    who: &'static str,
    line: &'a mut dyn FnMut(&str),
    stopped: &'a dyn Fn() -> bool,
    ceiling: Duration,
}

/// Install a project's own packages, with the command `prepare::packages` chose. The caller has
/// asked about trust: an install script is the project's code.
pub fn packages(
    wanted: &crate::prepare::Packages,
    mut line: impl FnMut(&str),
    stopped: impl Fn() -> bool,
) -> Result<(), String> {
    // Up while it runs, so an install that was stopped half way is not taken for a finished one:
    // the package managers make `node_modules` before they fill it.
    let unfinished = crate::prepare::unfinished(&wanted.dir)?;
    std::fs::write(&unfinished, []).map_err(|e| e.to_string())?;
    let mut command = Command::new(crate::path::posix_shell());
    command
        .arg("-c")
        .arg(format!("{} 2>&1", wanted.command))
        .current_dir(&wanted.dir);
    Run {
        who: "project's package",
        line: &mut line,
        stopped: &stopped,
        ceiling: CEILING,
    }
    .command(command)?;
    std::fs::remove_file(unfinished).map_err(|e| e.to_string())
}

/// Node and the GitHub CLI, fetched quietly once somebody has a lane: an agent's `npm` and `gh`
/// should work the first time it uses them. Never opens a window, and a failure is left for the
/// feature that needs the tool, which tries again and says why.
pub fn in_the_background() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        std::thread::spawn(|| {
            for tool in ["node", "gh"] {
                if missing(tool).is_some() {
                    let _ = run(tool, |_| {}, || false);
                }
            }
        });
    });
}

impl Run<'_> {
    /// Run one command to its end, its ceiling, or `stopped`.
    fn command(&mut self, mut command: Command) -> Result<(), String> {
        let who = self.who;
        // One pipe for both, joined here and not by the shell: PowerShell writes the reason a
        // script ended to stderr, and its own redirection turns a program's notes into failures.
        let (output, both) = std::io::pipe().map_err(|e| e.to_string())?;
        let mut child = command
            .stdin(Stdio::null())
            .stdout(both.try_clone().map_err(|e| e.to_string())?)
            .stderr(both)
            // Codex's script asks "[y/N]" — from /dev/tty when the daemon has one, which would
            // wait forever on a terminal nobody is looking at — unless told nobody is there.
            .env("CODEX_NON_INTERACTIVE", "1")
            .lead_group()
            .spawn()
            .map_err(|e| format!("couldn't start the {who} installer: {e}"))?;
        // It holds this end of the pipe, which would never close.
        drop(command);
        let pid = child.id();
        // Quitting the app ends the installer with it.
        let _tracked = crate::runtime::Tracked::new(pid);
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        // Drained on a thread so a chatty installer never fills the pipe and stalls mid-write.
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            let mut buf = Vec::new();
            while reader.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
                let _ = tx.send(String::from_utf8_lossy(&buf).trim_end().to_string());
                buf.clear();
            }
        });
        let deadline = Instant::now() + self.ceiling;
        loop {
            if (self.stopped)() {
                crate::signals::end_tree(pid);
                let _ = child.wait();
                return Err(STOPPED.into());
            }
            match rx.recv_timeout(POLL) {
                Ok(text) => (self.line)(&text),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) if Instant::now() < deadline => {}
                Err(_) => {
                    crate::signals::end_tree(pid);
                    let _ = child.wait();
                    return Err(format!(
                        "the {who} installer was still running after {} minutes, so Oya Factory stopped it",
                        self.ceiling.as_secs() / 60
                    ));
                }
            }
        }
        let status = child
            .wait()
            .map_err(|e| format!("the {who} installer: {e}"))?;
        if !status.success() {
            return Err(failed(who, status.code()));
        }
        Ok(())
    }
}

/// What `run` returns when its caller went away: not a failure anyone needs telling about.
pub const STOPPED: &str = "the install was stopped";

/// What a failed installer says. curl's 6 and 7 (no such host, no connection) are by far the most
/// common reason and mean something a person can fix, so they get words of their own.
fn failed(who: &str, code: Option<i32>) -> String {
    match code {
        Some(6 | 7) => format!(
            "the {who} installer couldn't reach the internet — check the connection and try again"
        ),
        Some(23) => {
            format!("the {who} installer couldn't save its files — check for free disk space")
        }
        Some(28) => {
            format!("the {who} download stopped moving — check the connection and try again")
        }
        Some(code) => format!("the {who} installer exited with code {code}"),
        None => format!("the {who} installer was stopped before it finished"),
    }
}

/// The shell a vendor documents its installer for, with stderr folded into stdout so the person
/// sees the reason a failure gives.
fn shell(command: &str) -> Command {
    #[cfg(windows)]
    {
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"])
            .arg(command)
            // Started from PowerShell 7, this would load 7's modules and lose `Get-FileHash`,
            // which the vendors' scripts check their downloads with.
            .env_remove("PSModulePath");
        c
    }
    #[cfg(not(windows))]
    {
        // bash, which the vendors' scripts need anyway, for pipefail: a curl that could not connect
        // fails the pipeline instead of `bash` reading an empty script and reporting success.
        let mut c = Command::new("bash");
        c.args(["-o", "pipefail", "-c"])
            .arg(format!("{{ {command}; }} 2>&1"));
        c
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every agent Keel drives installs on macOS and on Windows: the table cannot name a gap.
    #[test]
    fn every_agent_installs_on_every_os() {
        let programs: Vec<_> = TABLE.iter().map(|(p, ..)| *p).collect();
        assert_eq!(programs, ["claude", "codex", "agy", "opencode", "oya"]);
        // OpenCode has no PowerShell installer of its vendor's; Keel's follows the shell one.
        let (_, _, unix, windows) = TABLE[3];
        assert!(unix.starts_with("curl --proto =https") && unix.contains("opencode.ai/install"));
        assert!(windows.contains(
            "https://github.com/anomalyco/opencode/releases/download/$v/opencode-windows-x64-baseline.zip"
        ));
        assert!(windows.contains("^v2\\.") && windows.contains("did not match its checksum"));
        for (program, _, unix, windows) in &TABLE[..3] {
            assert!(unix.starts_with("curl --proto =https"), "{program}: {unix}");
            assert!(windows.starts_with("irm https://"), "{program}: {windows}");
        }
        assert_eq!(
            for_program("sh"),
            None,
            "no installer guessed for a program Keel doesn't drive"
        );
        // Oya: both OSes read the vendor's feed and refuse a download whose checksum differs.
        for script in [TABLE[4].2, TABLE[4].3] {
            assert!(
                script.contains("https://oyabrowser.com/downloads"),
                "{script}"
            );
            assert!(script.contains("did not match its checksum"), "{script}");
        }
        assert_eq!(needed("codex"), ["git", "codex"], "git before the agent");
    }

    #[test]
    fn no_oya_installer_where_oya_is_not_offered() {
        assert_eq!(installer("oya", false), None);
        assert!(installer("oya", true).is_some());
        assert!(installer("claude", false).is_some(), "agents still install");
    }

    #[cfg(unix)]
    #[test]
    fn the_installer_for_this_os_is_the_vendors_own() {
        for (program, script) in [
            ("claude", "https://claude.ai/install.sh"),
            ("agy", "antigravity.google/cli/install.sh"),
        ] {
            let How::Vendor(command) = for_program(program).unwrap().how else {
                panic!("{program} is its vendor's to install");
            };
            assert!(command.contains(script), "{command}");
        }
        assert_eq!(
            missing("sh"),
            None,
            "something on PATH is not installed again"
        );
    }

    /// Every agent's real installer, on a computer that has none of them. CI only, on macOS and
    /// Windows: it writes into the home folder of whoever runs it.
    #[test]
    #[ignore = "installs four programs into this user's home"]
    fn every_agents_installer_really_installs_it() {
        crate::path::adopt_shell_path();
        let mut failed = Vec::new();
        for program in ["claude", "codex", "agy", "opencode"] {
            match run(program, |line| println!("{line}"), || false) {
                Ok(()) if works(program) => {}
                other => failed.push(format!("{program}: {other:?}")),
            }
        }
        assert!(failed.is_empty(), "{failed:#?}");
    }

    /// PowerShell's own error once went nowhere, and the person read "exited with code 1".
    #[cfg(windows)]
    #[test]
    fn a_windows_installer_that_fails_says_why() {
        let mut seen = String::new();
        let result = Run {
            who: "Fake",
            line: &mut |line: &str| seen.push_str(line),
            stopped: &|| false,
            ceiling: CEILING,
        }
        .command(shell(
            "cmd /c 'echo a note>&2'; Get-FileHash $env:ComSpec | Out-Null; throw 'the reason'",
        ));
        assert!(result.is_err());
        assert!(
            seen.contains("a note") && seen.contains("the reason"),
            "{seen}"
        );
    }

    #[test]
    fn a_failed_install_names_the_installer_and_why() {
        assert!(failed("Codex", Some(7)).contains("couldn't reach the internet"));
        assert_eq!(
            failed("Codex", Some(1)),
            "the Codex installer exited with code 1"
        );
        assert!(failed("Codex", None).contains("stopped"));
    }

    /// An AppImage brings no Git, and a new Linux computer has none: it says what to install
    /// rather than going on without it.
    #[cfg(target_os = "linux")]
    #[test]
    fn linux_git_comes_from_the_distribution_and_says_so() {
        assert_eq!(for_program("git").unwrap().how, How::Distribution);
        assert!(FROM_THE_DISTRIBUTION.contains("sudo apt install git curl"));
    }

    /// Stop ends an install at once, tree and all, and says it was stopped rather than failed.
    #[cfg(unix)]
    #[test]
    fn a_stopped_install_ends_now() {
        let started = Instant::now();
        let (seen, asked) = (std::cell::RefCell::new(Vec::new()), std::cell::Cell::new(0));
        let stopped = || {
            asked.set(asked.get() + 1);
            asked.get() > 3
        };
        let result = Run {
            who: "Fake",
            line: &mut |l: &str| seen.borrow_mut().push(l.to_string()),
            stopped: &stopped,
            ceiling: CEILING,
        }
        .command(shell("echo starting; sleep 30"));
        assert_eq!(result, Err(STOPPED.into()));
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "took {:?}",
            started.elapsed()
        );
        assert_eq!(seen.borrow().as_slice(), ["starting"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_failing_installer_says_so() {
        let result = Run {
            who: "Fake",
            line: &mut |_: &str| {},
            stopped: &|| false,
            ceiling: CEILING,
        }
        .command(shell("echo nope; exit 3"));
        assert_eq!(result, Err("the Fake installer exited with code 3".into()));
    }

    /// A copy that fails is broken and one that is only slow is not, and a repaired one is seen.
    #[cfg(unix)]
    #[test]
    fn a_failing_copy_is_broken_and_a_repaired_one_is_not() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let tool = dir.path().join("tool");
        let write = |body: &str| {
            std::fs::write(&tool, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        assert!(!starts(&tool), "not there");
        write("exit 126");
        assert!(!starts(&tool));
        // Fails the first time only: one bad moment is not a broken program.
        write("[ -e \"$0.ran\" ] || { touch \"$0.ran\"; exit 1; }");
        assert!(starts(&tool));
    }

    /// Two daemons on a fresh machine: the second waits its turn, and Stop ends the wait.
    #[test]
    fn a_second_install_of_one_program_waits_and_can_be_stopped() {
        let held = one_at_a_time("fake", &|| false).unwrap();
        let asked = std::cell::Cell::new(0);
        let stopped = || asked.replace(asked.get() + 1) > 1;
        assert_eq!(one_at_a_time("fake", &stopped).unwrap_err(), STOPPED);
        assert!(one_at_a_time("another", &|| false).is_ok());
        drop(held);
        assert!(one_at_a_time("fake", &|| false).is_ok());
    }

    /// The shell folds stderr in and a failing pipeline fails: what `run` relies on to say why.
    #[cfg(unix)]
    #[test]
    fn the_shell_reports_a_failed_pipeline_and_its_stderr() {
        let out = shell("echo said >&2; false | cat").output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "said");
        assert!(!out.status.success());
    }
}
