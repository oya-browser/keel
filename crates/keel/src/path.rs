//! Finding the tools a shell would find.
//!
//! An application launched from the Dock inherits launchd's `PATH` — `/usr/bin:/bin:/usr/sbin:/sbin`
//! — and never reads a shell profile. So `claude`, installed to `~/.local/bin` by its own native
//! installer, is not there. Neither is Homebrew at `/opt/homebrew/bin`, nor bun, nor cargo.
//!
//! The symptom is worse than "not found", because it is inconsistent: Keel reads `~/.claude.json`
//! directly and reports the signed-in account correctly, then fails to run the binary and says it
//! is not installed. "You are logged in as you@example.com" directly above "not found on your
//! PATH" reads as a bug in Keel, which is fair, because it is one.
//!
//! Every GUI developer tool has this problem and they all solve it the same way: ask the login
//! shell what its environment and `PATH` are, once, at startup.

#[cfg(not(windows))]
use std::collections::BTreeSet;

/// Directories worth having whether or not the shell answers.
///
/// The union is deliberate. A shell that fails, hangs, or has a profile that never sets `PATH`
/// should leave Keel no worse off than a hardcoded list, and a shell that answers should be able
/// to add to it rather than replace it.
#[cfg(not(windows))]
fn well_known() -> Vec<String> {
    let home = keel_workspace::home()
        .map(String::from)
        .ok_or(std::env::VarError::NotPresent)
        .unwrap_or_default();
    [
        // Where `claude`'s own installer puts it.
        format!("{home}/.local/bin"),
        // Where OpenCode's installer puts it.
        format!("{home}/.opencode/bin"),
        format!("{home}/.bun/bin"),
        format!("{home}/.cargo/bin"),
        format!("{home}/.deno/bin"),
        format!("{home}/.volta/bin"),
        format!("{home}/go/bin"),
        // Homebrew, both architectures.
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
        "/usr/local/sbin".into(),
        // Where gcloud's installer lands by default.
        format!("{home}/google-cloud-sdk/bin"),
    ]
    .into_iter()
    // Keep locations that do not exist yet: first-run setup may create ~/.local/bin after
    // startup, and the freshly installed CLI must be usable without restarting the app.
    .collect()
}

/// New scratch daemons still inherit the desktop's pre-installation PATH. Include both
/// machine-wide installers without overriding a tool the person selected explicitly.
#[cfg(any(windows, test))]
fn include_git_tools(dirs: &mut Vec<std::path::PathBuf>, programs: &std::path::Path) {
    for tool in [
        programs.join("Git").join("cmd"),
        programs.join("GitHub CLI"),
    ] {
        if !dirs.contains(&tool) {
            dirs.push(tool);
        }
    }
}

/// A Windows app inherits the PATH the system keeps for the user; there is no login shell to ask
/// and no Homebrew to add. Only the folders the agents' native installers write to, which Keel may
/// install into after startup (`install.rs`) and must then find without a restart.
#[cfg(windows)]
pub fn adopt_shell_path() {
    let mut dirs: Vec<_> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    // Where Claude Code, Codex, Antigravity and OpenCode install, each read from its installer.
    let (first, last) = crate::install::owned::bin_dirs();
    // Once each: a `keel` started by a daemon inherits a PATH that already has them.
    dirs.retain(|dir| !first.contains(dir) && !last.contains(dir));
    dirs.splice(0..0, first);
    let home = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from);
    let app_data = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
    let installs = [
        home.as_ref().map(|h| h.join(".opencode").join("bin")),
        home.map(|h| h.join(".local").join("bin")),
        app_data
            .as_ref()
            .map(|a| a.join("Programs").join("OpenAI").join("Codex").join("bin")),
        app_data.map(|a| a.join("agy").join("bin")),
    ];
    for dir in installs.into_iter().flatten() {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    if let Some(programs) = std::env::var_os("ProgramFiles") {
        include_git_tools(&mut dirs, std::path::Path::new(&programs));
    }
    dirs.extend(last);
    if let Ok(joined) = std::env::join_paths(dirs) {
        // Safety: called once, at the top of main, before any thread is spawned.
        unsafe { std::env::set_var("PATH", joined) };
    }
}

/// Adopt the Windows `PATH` at startup; Windows has no login shell environment to read.
#[cfg(windows)]
pub fn adopt_shell_env() {
    adopt_shell_path();
}

/// Merge the shell's `PATH`, the well-known locations, and whatever we already had.
///
/// Order is preserved and duplicates dropped, so a tool the user shadowed deliberately stays
/// shadowed — appending our guesses after their `PATH` rather than in front of it.
#[cfg(not(windows))]
fn merge_path(
    first: &[std::path::PathBuf],
    shell: Option<&str>,
    inherited: Option<&str>,
    known: &[String],
    last: &[std::path::PathBuf],
) -> Option<String> {
    let mut seen = BTreeSet::new();
    let mut parts: Vec<String> = Vec::new();

    let mut push = |dir: &str| {
        if !dir.is_empty() && seen.insert(dir.to_string()) {
            parts.push(dir.to_string());
        }
    };

    for dir in first {
        push(&dir.to_string_lossy());
    }
    if let Some(from_shell) = shell {
        for dir in from_shell.split(':') {
            push(dir);
        }
    }
    if let Some(inherited) = inherited {
        for dir in inherited.split(':') {
            push(dir);
        }
    }
    for dir in known {
        push(dir);
    }
    for dir in last {
        push(&dir.to_string_lossy());
    }

    (!parts.is_empty()).then(|| parts.join(":"))
}

/// Adopt the user's shell environment and `PATH` at startup.
///
/// Safe to call more than once; the launch environment keeps precedence over shell-only values and
/// the `PATH` merge is a fixed point.
#[cfg(not(windows))]
pub fn adopt_shell_env() {
    let from_shell = crate::shell_env::read();
    if let Some(entries) = &from_shell {
        crate::shell_env::import(entries);
    }

    // Ours go first only where the person's own copy does not run; see `install::owned`.
    let (first, last) = crate::install::owned::bin_dirs();
    let shell = from_shell.as_deref().and_then(crate::shell_env::shell_path);
    let inherited = std::env::var("PATH").ok();
    let known = well_known();
    if let Some(path) = merge_path(
        &first,
        shell.as_deref(),
        inherited.as_deref(),
        &known,
        &last,
    ) {
        // set_var: called once at the top of main, before any thread is spawned.
        unsafe { std::env::set_var("PATH", path) };
    }
    #[cfg(target_os = "macos")]
    if let Some(dir) = crate::install::owned::developer_dir() {
        // set_var: as above.
        unsafe { std::env::set_var("DEVELOPER_DIR", dir) };
    }
}

/// Backwards-compatible name for [`adopt_shell_env`], kept for existing callers.
#[cfg(not(windows))]
#[allow(dead_code)]
pub fn adopt_shell_path() {
    adopt_shell_env();
}

/// The shell that runs a command line the agent or the project wrote: `sh` on Unix, Git Bash on
/// Windows — those lines are bash syntax, and Claude Code itself requires Git Bash there, so it is
/// installed wherever Keel is useful. Found the way Claude Code finds it: its own variable first,
/// then the `bash.exe` that ships beside `git.exe`.
pub fn posix_shell() -> std::ffi::OsString {
    #[cfg(windows)]
    {
        if let Some(path) = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH") {
            return path;
        }
        if let Some(git) = crate::permissions::find_on_path("git") {
            // `…\Git\cmd\git.exe` or `…\Git\bin\git.exe`; bash is in `…\Git\bin`.
            for up in git.ancestors().skip(1).take(3) {
                let bash = up.join("bin").join("bash.exe");
                if bash.is_file() {
                    return bash.into_os_string();
                }
            }
        }
        "bash".into()
    }
    #[cfg(not(windows))]
    {
        "sh".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stale_windows_path_finds_new_git_tools_after_existing_choices() {
        let programs = std::path::Path::new("Program Files");
        let chosen = std::path::PathBuf::from("tools");
        let git = programs.join("Git").join("cmd");
        let mut dirs = vec![chosen.clone(), git.clone()];
        include_git_tools(&mut dirs, programs);
        include_git_tools(&mut dirs, programs);
        assert_eq!(dirs, [chosen, git, programs.join("GitHub CLI")]);
    }

    /// No test sets an environment variable.
    ///
    /// `cargo test` is one process and a thread pool; an environment variable is process-global.
    /// A test that sets one is setting it for whatever else is running at that instant, and Rust
    /// 2024 made `set_var` `unsafe` because of exactly that.
    ///
    /// It cost a red CI on a release commit. `connect::tests` set `HOME=/Users/x` to check tilde
    /// expansion; on Linux the `trash` crate resolves `$HOME/.local/share/Trash`, so whichever
    /// test happened to be discarding files at that moment tried to write into `/Users/x` and
    /// failed with `PermissionDenied`. It passed on macOS, where the trash does not consult
    /// `HOME` — so `make check` was green on the machine it runs on and the failure only ever
    /// appeared in CI, and only when the scheduling lined up.
    ///
    /// The fix is never a lock around the mutation; it is a function that takes the value.
    ///
    /// The one legitimate call is in this file: `augment_path`, once, at the top of `main`,
    /// before any thread exists. Production code with the same justification may say so with
    /// `// set_var: <reason>` on the line above.
    #[test]
    fn no_test_mutates_the_environment() {
        let mut offenders = Vec::new();
        for entry in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src"))
            .expect("the crate's own sources")
            .filter_map(Result::ok)
        {
            let path = entry.path();
            if path.extension().is_none_or(|e| e != "rs") {
                continue;
            }
            let source = std::fs::read_to_string(&path).unwrap_or_default();
            let Some(tests) = source.find("#[cfg(test)]") else {
                continue;
            };
            // Code, not prose — this test's own explanation names the call it forbids — and the
            // needle is assembled rather than written, because otherwise this line is a hit.
            let needle = concat!("set_", "var(");
            let calls_it = source[tests..]
                .lines()
                .filter(|l| !l.trim_start().starts_with("//"))
                .any(|l| l.contains(needle));
            if calls_it {
                offenders.push(path.file_name().unwrap().to_string_lossy().into_owned());
            }
        }
        assert!(
            offenders.is_empty(),
            "these files set an environment variable from a test: {offenders:?}. \
             Pass the value to the function instead — the variable is shared with every other \
             test running at the same moment."
        );
    }

    /// Whatever else happens, the places these tools actually install to have to be reachable.
    #[test]
    fn the_search_path_covers_where_things_install() {
        adopt_shell_path();
        let path = std::env::var("PATH").unwrap_or_default();
        let home = keel_workspace::home()
            .map(String::from)
            .ok_or(std::env::VarError::NotPresent)
            .unwrap_or_default();

        for dir in [format!("{home}/.local/bin"), "/opt/homebrew/bin".into()] {
            if std::path::Path::new(&dir).is_dir() {
                assert!(
                    path.split(':').any(|p| p == dir),
                    "{dir} exists but is not on the search path"
                );
            }
        }
    }

    /// Running it twice must not double the path, or a relaunch loop grows it without bound.
    #[test]
    fn adopting_twice_changes_nothing() {
        adopt_shell_path();
        let once = std::env::var("PATH").unwrap_or_default();
        adopt_shell_path();
        assert_eq!(once, std::env::var("PATH").unwrap_or_default());
    }

    #[cfg(not(windows))]
    #[test]
    fn merge_path_orders_owned_shell_inherited_wellknown_ownedlast() {
        let first = vec![std::path::PathBuf::from("/owned/first")];
        let last = vec![std::path::PathBuf::from("/owned/last")];
        let known = vec!["/known".to_string()];
        let path = merge_path(
            &first,
            Some("/shell:/dup"),
            Some("/dup:/inherited"),
            &known,
            &last,
        )
        .unwrap();
        assert_eq!(
            path,
            "/owned/first:/shell:/dup:/inherited:/known:/owned/last"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn merge_path_deduplicates_drops_empty_and_is_idempotent() {
        let first = vec![std::path::PathBuf::from("/owned/first")];
        let last = vec![std::path::PathBuf::from("/owned/last")];
        let known = vec!["/known".to_string()];
        let once = merge_path(
            &first,
            Some(":/shell::/owned/first"),
            Some("/shell:/inherited"),
            &known,
            &last,
        )
        .unwrap();
        assert_eq!(once, "/owned/first:/shell:/inherited:/known:/owned/last");
        let twice = merge_path(&first, Some(&once), Some(&once), &known, &last).unwrap();
        assert_eq!(twice, once);
        assert_eq!(merge_path(&[], Some("::"), None, &[], &[]), None);
    }
}
