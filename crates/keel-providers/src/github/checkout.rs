//! Treat both the GitHub picker and pasted links as untrusted until the remote and folder agree.
use camino::{Utf8Path, Utf8PathBuf};
use std::io::{self, ErrorKind};
use std::process::{Command, Output, Stdio};

/// A safe recovery reason, never the command output, which can include credentials and repository names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloneError {
    Invalid,
    Location,
    Exists,
    MissingGit,
    Denied,
    Offline,
    Failed,
    Partial,
}

const MAX_OWNER: usize = 39;
const MAX_NAME: usize = 100;

/// A validated GitHub HTTPS remote with a single local directory name, never a path or Git option.
#[derive(Debug, PartialEq, Eq)]
pub struct Repository {
    remote: String,
    name: String,
}

fn valid_owner(owner: &str) -> bool {
    !owner.is_empty()
        && owner.len() <= MAX_OWNER
        && !owner.starts_with('-')
        && !owner.ends_with('-')
        && owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

// These names also designate devices with an extension on Windows. Reject them on every platform.
fn device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT")))
        .is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'9']))
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME
        && !name.ends_with('.')
        && !name.eq_ignore_ascii_case(".git")
        && !device(name)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
}

impl Repository {
    /// Parse raw segments before URL normalization could erase traversal or an embedded credential.
    pub fn parse(url: &str, name: &str) -> Result<Self, CloneError> {
        let path = url
            .strip_prefix("https://github.com/")
            .or_else(|| url.strip_prefix("https://www.github.com/"))
            .ok_or(CloneError::Invalid)?;
        let (owner, repo) = path
            .strip_suffix('/')
            .unwrap_or(path)
            .split_once('/')
            .ok_or(CloneError::Invalid)?;
        if repo.strip_suffix(".git").unwrap_or(repo) != name
            || !valid_owner(owner)
            || !valid_name(name)
        {
            return Err(CloneError::Invalid);
        }
        Ok(Self {
            remote: format!("https://github.com/{owner}/{name}.git"),
            name: name.to_owned(),
        })
    }

    /// Reserve first so concurrent clicks cannot populate an existing checkout. A failed clone
    /// may have written files, so only an empty folder we just created can be removed.
    pub fn clone_with(
        &self,
        parent: &Utf8Path,
        token: Option<&str>,
        run: impl FnOnce(Command) -> io::Result<Output>,
    ) -> Result<Utf8PathBuf, CloneError> {
        if !parent.is_absolute() {
            return Err(CloneError::Location);
        }
        let root = parent
            .canonicalize_utf8()
            .map_err(|_| CloneError::Location)?;
        let target = root.join(&self.name);
        std::fs::create_dir(&target).map_err(|e| match e.kind() {
            ErrorKind::AlreadyExists => CloneError::Exists,
            _ => CloneError::Location,
        })?;
        let result = run(self.command(&target, token))
            .map_err(launch_failure)
            .and_then(check);
        match result {
            Ok(()) => Ok(target),
            Err(reason) if std::fs::remove_dir(&target).is_ok() => Err(reason),
            Err(_) => Err(CloneError::Partial),
        }
    }

    fn command(&self, target: &Utf8Path, token: Option<&str>) -> Command {
        let mut command = Command::new("git");
        command
            .current_dir(target)
            .stdin(Stdio::null())
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "")
            .env_remove("SSH_ASKPASS")
            .env("GCM_INTERACTIVE", "never");
        if let Some(token) = token {
            command
                .env("KEEL_GITHUB_TOKEN", token)
                .args(["-c", "credential.helper="])
                .args([
                    "-c",
                    &format!("credential.https://github.com.helper={CREDENTIAL_HELPER}"),
                ]);
        }
        command.args(["clone", "--depth", "1", "--", &self.remote, "."]);
        command
    }
}

fn launch_failure(error: io::Error) -> CloneError {
    match error.kind() {
        ErrorKind::NotFound => CloneError::MissingGit,
        ErrorKind::TimedOut => CloneError::Offline,
        _ => CloneError::Failed,
    }
}

fn check(output: Output) -> Result<(), CloneError> {
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let contains = |words: &[&str]| words.iter().any(|word| detail.contains(word));
    if contains(&[
        "authentication failed",
        "could not read username",
        "repository not found",
        "access denied",
        "terminal prompts disabled",
        "returned error: 401",
        "returned error: 403",
        "returned error: 404",
    ]) {
        return Err(CloneError::Denied);
    }
    if contains(&[
        "could not resolve",
        "failed to connect",
        "unable to access",
        "timed out",
        "network is unreachable",
    ]) {
        return Err(CloneError::Offline);
    }
    Err(CloneError::Failed)
}

/// Keep the provider entry point for callers outside the daemon. The desktop supplies its
/// bounded command runner directly to the validated repository.
pub fn clone(url: &str, parent: &Utf8Path, name: &str) -> Result<Utf8PathBuf, String> {
    Repository::parse(url, name)
        .and_then(|repo| {
            repo.clone_with(
                parent,
                crate::credentials::github_token().as_deref(),
                |mut cmd| cmd.output(),
            )
        })
        .map_err(|error| format!("GitHub clone failed ({error:?})"))
}

/// A credential helper that answers with the token Keel already holds, for this one `git` and
/// nothing else.
///
/// The token travels in the environment, never on the command line — an argument list is world
/// readable through `ps` — and never into `.git/config`, which an embedded `https://token@host`
/// URL would leave on disk in the clone. The empty helper first resets the ones git would
/// otherwise inherit, so ours is the one that answers.
///
/// Installed under `credential.https://github.com.helper`, which is git's own per-URL form: a
/// helper installed as plain `credential.helper` answers for *every* host, and the URL reaching
/// this function arrives over loopback, where any page in a browser can post one. A redirect or a
/// crafted `clone_url` would then have git hand the person's GitHub token to whoever asked.
/// `Repository::parse` refuses the URL as well; this is the half that holds if a redirect gets past
/// it.
const CREDENTIAL_HELPER: &str = "!f() { test \"$1\" = get && printf 'username=x-access-token\\npassword=%s\\n' \"$KEEL_GITHUB_TOKEN\"; }; f";

#[cfg(test)]
mod tests;
