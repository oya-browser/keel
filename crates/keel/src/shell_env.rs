//! Read the environment exported by the user's login shell.
//!
//! A desktop app inherits launchd's small environment and never reads `~/.zshrc` or `~/.bashrc`.
//! Asking the shell only for `$PATH` left every other exported value — an API key, a tool's config
//! directory — out of the daemon and every agent or terminal it starts.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStringExt;
use std::process::Command;
use std::time::{Duration, Instant};

/// How long a shell profile may take before startup stops waiting for it.
const SHELL_ENV_TIMEOUT: Duration = Duration::from_secs(5);
/// Cap on captured output, including banners and stderr, before the probe is stopped.
const SHELL_ENV_LIMIT: usize = 4 * 1024 * 1024;

/// Records that delimit the environment after any banner a profile printed to stdout.
const BEGIN: &str = "KEEL_ENV_V1";
const END: &str = "KEEL_ENV_V1_END";

/// Shell session state that describes the probe process, not the user's environment.
const SHELL_STATE: &[&str] = &["PATH", "PWD", "OLDPWD", "SHLVL", "_"];

/// Bash's login shell reads profile files but not `~/.bashrc` unless a profile sources it.
const BASH_RC: &str = r#"if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc" || true; fi
"#;

/// The shell to fall back to when the launch environment did not name one.
#[cfg(target_os = "macos")]
fn default_shell() -> OsString {
    OsString::from("/bin/zsh")
}

/// Linux desktops usually launch with no `SHELL`; `/bin/sh` is always present and reads profiles.
#[cfg(not(target_os = "macos"))]
fn default_shell() -> OsString {
    OsString::from("/bin/sh")
}

/// Read the user's shell environment once at startup, bounded and without failing the app.
pub(crate) fn read() -> Option<Vec<(OsString, OsString)>> {
    let shell = std::env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(default_shell);
    read_within(&shell, SHELL_ENV_TIMEOUT, SHELL_ENV_LIMIT)
}

/// The probe command: a login and interactive shell, NUL-delimited output, and explicit markers.
fn script_for(shell: &OsStr) -> String {
    let mut script = String::new();
    if is_bash(shell) {
        script.push_str(BASH_RC);
    }
    script.push_str(&format!(
        "printf '\\000{}\\000'\n\
         printf 'PATH=%s\\000' \"$PATH\"\n\
         command env -0 || true\n\
         printf '\\000{}\\000'",
        BEGIN, END
    ));
    script
}

/// Whether the shell needs its interactive `.bashrc` sourced after the login profile ran.
fn is_bash(shell: &OsStr) -> bool {
    std::path::Path::new(shell)
        .file_name()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name == "bash")
}

/// The bounded seam tests use to run the probe with a chosen shell and deadline.
fn read_within(
    shell: &OsStr,
    ceiling: Duration,
    limit: usize,
) -> Option<Vec<(OsString, OsString)>> {
    read_in(shell, ceiling, limit, None)
}

/// Run the probe with an optional home override for hermetic tests.
///
/// The wrapper discards the shell's stderr before the profile runs, so a profile that prints more
/// than the bounded helper's stderr cap cannot drop the environment it just exported.
fn read_in(
    shell: &OsStr,
    ceiling: Duration,
    limit: usize,
    home: Option<&std::path::Path>,
) -> Option<Vec<(OsString, OsString)>> {
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg(r#"exec "$0" -lic "$1" 2>/dev/null"#)
        .arg(shell)
        .arg(script_for(shell));
    if let Some(home) = home {
        command.env("HOME", home);
        command.env_remove("ZDOTDIR");
    }
    let output = crate::git::bounded_before(command, Instant::now() + ceiling, limit).ok()?;
    parse(&output.stdout)
}

/// Parse the marker-delimited, NUL-separated environment from the probe's stdout.
///
/// Requires both markers so a profile that hangs or is killed partway cannot apply a partial
/// environment; banner text before the start marker is ignored.
fn parse(stdout: &[u8]) -> Option<Vec<(OsString, OsString)>> {
    let mut inside = false;
    let mut ended = false;
    let mut found = BTreeMap::new();
    for record in stdout.split(|byte| *byte == 0) {
        if !inside {
            inside = record == BEGIN.as_bytes();
            continue;
        }
        if record == END.as_bytes() {
            ended = true;
            break;
        }
        if let Some((name, value)) = pair(record) {
            found.insert(name, value);
        }
    }
    (inside && ended).then(|| found.into_iter().collect())
}

/// One `NAME=value` environment record, preserving values after the first `=`.
fn pair(record: &[u8]) -> Option<(OsString, OsString)> {
    let at = record.iter().position(|byte| *byte == b'=')?;
    let (name, value) = record.split_at(at);
    let valid = !name.is_empty()
        && !name
            .iter()
            .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control());
    if !valid {
        return None;
    }
    Some((
        OsString::from_vec(name.to_vec()),
        OsString::from_vec(value[1..].to_vec()),
    ))
}

/// Shell exports to add: skip session state and anything the launch environment already set.
fn missing(
    shell: &[(OsString, OsString)],
    inherited: &BTreeMap<OsString, OsString>,
) -> Vec<(OsString, OsString)> {
    let mut add = Vec::new();
    for (name, value) in shell {
        let transient = SHELL_STATE
            .iter()
            .any(|state| name.as_os_str() == OsStr::new(state));
        if !transient && !inherited.contains_key(name) {
            add.push((name.clone(), value.clone()));
        }
    }
    add
}

/// The shell's `PATH` entry, if the probe returned one.
pub(crate) fn shell_path(entries: &[(OsString, OsString)]) -> Option<String> {
    let (_, value) = entries
        .iter()
        .find(|(name, _)| name.as_os_str() == OsStr::new("PATH"))?;
    (!value.is_empty()).then(|| value.to_string_lossy().into_owned())
}

/// Add the shell-only variables to this process without overriding what the launch environment set.
pub(crate) fn import(entries: &[(OsString, OsString)]) {
    let inherited: BTreeMap<OsString, OsString> = std::env::vars_os().collect();
    for (name, value) in missing(entries, &inherited) {
        // set_var: called once at startup, before any thread is spawned.
        unsafe { std::env::set_var(name, value) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    fn value<'a>(entries: &'a [(OsString, OsString)], key: &str) -> Option<&'a str> {
        entries
            .iter()
            .find(|(name, _)| name.as_os_str() == OsStr::new(key))
            .and_then(|(_, value)| value.to_str())
    }

    fn probe(records: &[&str]) -> Vec<u8> {
        let mut out = b"banner without a newline".to_vec();
        out.push(0);
        out.extend_from_slice(BEGIN.as_bytes());
        out.push(0);
        for record in records {
            out.extend_from_slice(record.as_bytes());
            out.push(0);
        }
        out.extend_from_slice(END.as_bytes());
        out.push(0);
        out
    }

    fn map(entries: &[(&str, &str)]) -> BTreeMap<OsString, OsString> {
        entries
            .iter()
            .map(|&(key, value)| (OsString::from(key), OsString::from(value)))
            .collect()
    }

    fn shell(entries: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        entries
            .iter()
            .map(|&(key, value)| (OsString::from(key), OsString::from(value)))
            .collect()
    }

    fn fake_shell(body: &str) -> tempfile::TempDir {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fake-shell");
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        dir
    }

    #[test]
    fn parse_keeps_multiline_equals_whitespace_and_empty_values() {
        let entries = parse(&probe(&[
            "OU_API_KEY=a=b\nline two ",
            "SPACED=  value  ",
            "EMPTY=",
        ]))
        .unwrap();
        assert_eq!(value(&entries, "OU_API_KEY"), Some("a=b\nline two "));
        assert_eq!(value(&entries, "SPACED"), Some("  value  "));
        assert_eq!(value(&entries, "EMPTY"), Some(""));
    }

    #[test]
    fn parse_ignores_banner_without_newline_and_requires_end_marker() {
        let entries = parse(&probe(&["OU_API_KEY=yes"])).unwrap();
        assert_eq!(value(&entries, "OU_API_KEY"), Some("yes"));

        let mut truncated = probe(&["OU_API_KEY=yes"]);
        truncated.truncate(truncated.len() - END.len() - 1);
        assert!(parse(&truncated).is_none());
        assert!(parse(b"no markers at all").is_none());
    }

    #[test]
    fn parse_keeps_path_when_env_output_is_usage_text() {
        let entries = parse(&probe(&["PATH=/usr/bin", "env: illegal option -- 0"])).unwrap();
        assert_eq!(value(&entries, "PATH"), Some("/usr/bin"));
    }

    #[test]
    fn launch_environment_wins_even_when_empty() {
        let entries = shell(&[("OU_API_KEY", "from-zshrc"), ("OTHER", "new")]);
        let inherited = map(&[("OU_API_KEY", "")]);
        assert_eq!(missing(&entries, &inherited), shell(&[("OTHER", "new")]));
    }

    #[test]
    fn shell_only_variables_are_added() {
        let entries = shell(&[("OU_API_KEY", "from-zshrc")]);
        assert_eq!(
            missing(&entries, &BTreeMap::new()),
            shell(&[("OU_API_KEY", "from-zshrc")])
        );
    }

    #[test]
    fn transient_shell_state_is_excluded() {
        let entries = shell(&[
            ("PATH", "/bin"),
            ("PWD", "/somewhere"),
            ("OLDPWD", "/elsewhere"),
            ("SHLVL", "2"),
            ("_", "/usr/bin/env"),
            ("OU_API_KEY", "from-zshrc"),
        ]);
        assert_eq!(
            missing(&entries, &BTreeMap::new()),
            shell(&[("OU_API_KEY", "from-zshrc")])
        );
    }

    #[test]
    fn probe_returns_none_on_failed_shell() {
        let dir = fake_shell("exit 1");
        let shell = dir.path().join("fake-shell");
        assert!(read_within(shell.as_os_str(), SHELL_ENV_TIMEOUT, SHELL_ENV_LIMIT).is_none());
    }

    #[test]
    fn probe_bounds_slow_shell_at_ceiling() {
        let dir = fake_shell("exec sleep 5");
        let shell = dir.path().join("fake-shell");
        let started = Instant::now();
        assert!(
            read_within(
                shell.as_os_str(),
                Duration::from_millis(100),
                SHELL_ENV_LIMIT
            )
            .is_none()
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "waited {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn probe_rejects_oversized_output() {
        let dir = fake_shell("printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'");
        let shell = dir.path().join("fake-shell");
        assert!(read_within(shell.as_os_str(), SHELL_ENV_TIMEOUT, 16).is_none());
    }

    #[test]
    fn probe_ignores_noisy_stderr() {
        let dir = fake_shell(
            "i=0\n\
             while [ \"$i\" -lt 1200 ]; do\n\
             printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' >&2\n\
             i=$((i + 1))\n\
             done\n\
             printf '\\000KEEL_ENV_V1\\000OU_API_KEY=from-noisy\\000\\000KEEL_ENV_V1_END\\000'",
        );
        let shell = dir.path().join("fake-shell");
        let entries = read_within(shell.as_os_str(), SHELL_ENV_TIMEOUT, SHELL_ENV_LIMIT).unwrap();
        assert_eq!(value(&entries, "OU_API_KEY"), Some("from-noisy"));
    }

    #[test]
    fn probe_accepts_banner_on_stdout() {
        let dir = fake_shell(
            "printf 'banner without newline'\n\
             printf '\\000KEEL_ENV_V1\\000'\n\
             printf 'OU_API_KEY=from-banner\\000'\n\
             printf '\\000KEEL_ENV_V1_END\\000'",
        );
        let shell = dir.path().join("fake-shell");
        let entries = read_within(shell.as_os_str(), SHELL_ENV_TIMEOUT, SHELL_ENV_LIMIT).unwrap();
        assert_eq!(value(&entries, "OU_API_KEY"), Some("from-banner"));
    }

    #[test]
    fn zsh_probe_reads_zshrc_exports() {
        let zsh = Path::new("/bin/zsh");
        if !zsh.is_file() {
            return;
        }
        let home = tempfile::tempdir().unwrap();
        fs::write(home.path().join(".zshrc"), "export OU_API_KEY=from-zshrc\n").unwrap();
        let entries = read_in(
            zsh.as_os_str(),
            SHELL_ENV_TIMEOUT,
            SHELL_ENV_LIMIT,
            Some(home.path()),
        )
        .expect("zsh probe should parse");
        assert_eq!(value(&entries, "OU_API_KEY"), Some("from-zshrc"));
    }

    #[test]
    fn bash_probe_reads_bashrc_exports() {
        let bash = Path::new("/bin/bash");
        if !bash.is_file() {
            return;
        }
        let home = tempfile::tempdir().unwrap();
        fs::write(
            home.path().join(".bashrc"),
            "export OU_API_KEY=from-bashrc\n",
        )
        .unwrap();
        let entries = read_in(
            bash.as_os_str(),
            SHELL_ENV_TIMEOUT,
            SHELL_ENV_LIMIT,
            Some(home.path()),
        )
        .expect("bash probe should parse");
        assert_eq!(value(&entries, "OU_API_KEY"), Some("from-bashrc"));
    }
}
