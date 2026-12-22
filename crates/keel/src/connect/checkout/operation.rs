//! Reuse project receipts so losing a success response never requires cloning into an existing folder.
use super::{CloneBody, CloneError, Repository, bad, reason};
use crate::git;
use crate::project::{Created, run_operation};
use axum::http::HeaderMap;
use camino::{Utf8Path, Utf8PathBuf};
use keel_workspace::Real;
use std::time::{Duration, Instant};

const KEY_LENGTH: usize = 36;
const ORIGIN_LIMIT: usize = 1024;
const ORIGIN_TIMEOUT: Duration = Duration::from_secs(3);

/// Scope UUIDs to checkout receipts and retain compatibility with earlier desktop clients.
pub(super) fn identity(headers: &HeaderMap) -> Result<Option<String>, CloneError> {
    let Some(value) = headers.get("idempotency-key") else {
        return Ok(None);
    };
    let id = value.to_str().map_err(|_| CloneError::Invalid)?;
    if id.len() != KEY_LENGTH || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(CloneError::Invalid);
    }
    Ok(Some(format!("clone-{id}")))
}

// Read only this checkout's own remote. Includes and inherited Git configuration could
// otherwise supply a matching URL for a different repository at the same location.
fn same_origin(target: &Utf8Path, body: &CloneBody) -> bool {
    let config = target.join(".git/config");
    if !config.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return false;
    }
    let mut command = git::command(target);
    command.args([
        "config",
        "--no-includes",
        "--file",
        ".git/config",
        "--null",
        "--get-all",
        "remote.origin.url",
    ]);
    let Ok(out) = git::bounded_before(command, Instant::now() + ORIGIN_TIMEOUT, ORIGIN_LIMIT)
    else {
        return false;
    };
    let Some(url) = std::str::from_utf8(&out.stdout)
        .ok()
        .and_then(|s| s.strip_suffix('\0'))
    else {
        return false;
    };
    out.status.success()
        && Repository::parse(url, &body.name)
            .is_ok_and(|found| Repository::parse(&body.clone_url, &body.name) == Ok(found))
}

/// Normalize the drive path before it becomes a project key. A receipt must still refer to
/// this checkout, never to an arbitrary path from disk or a directory replaced with a link.
pub(super) fn run(
    parent: &Utf8Path,
    key: Option<&str>,
    body: &CloneBody,
    checkout: impl FnOnce(&Utf8Path) -> Result<Utf8PathBuf, CloneError>,
) -> Result<Utf8PathBuf, CloneError> {
    if !parent.is_absolute() {
        return Err(CloneError::Location);
    }
    let root = parent.real().map_err(|_| CloneError::Location)?;
    let target = root.join(&body.name);
    let mut failure = None;
    let mut replay = true;
    let create = || {
        replay = false;
        let path = checkout(&root).and_then(|p| p.real().map_err(|_| CloneError::Partial));
        path.map(|path| Created {
            name: body.name.clone(),
            path: path.to_string(),
            git_failure: None,
        })
        .map_err(|error| {
            failure = Some(error);
            bad(reason(error))
        })
    };
    let result = match key {
        Some(id) => run_operation(&root, id, body, create),
        None => create(),
    };
    let receipt = result.map_err(|_| failure.unwrap_or(CloneError::Failed))?;
    if receipt.path != target.as_str()
        || !target.symlink_metadata().is_ok_and(|m| m.is_dir())
        || !target
            .join(".git")
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir())
    {
        return Err(CloneError::Partial);
    }
    if replay && !same_origin(&target, body) {
        return Err(CloneError::Exists);
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn request() -> CloneBody {
        CloneBody {
            clone_url: "https://github.com/owner/demo.git".into(),
            name: "demo".into(),
            parent: None,
        }
    }
    fn fake_clone(root: &Utf8Path) -> Result<Utf8PathBuf, CloneError> {
        let path = root.join("demo");
        std::fs::create_dir_all(path.join(".git")).unwrap();
        std::fs::write(
            path.join(".git/config"),
            "[remote \"origin\"]\nurl = https://github.com/owner/demo.git\n",
        )
        .unwrap();
        path.canonicalize_utf8().map_err(|_| CloneError::Location)
    }

    #[test]
    fn a_lost_success_replays_the_same_plain_project_path_and_never_reclones() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(tmp.path()).unwrap();
        let id = Some("clone-first");
        let expected = parent.real().unwrap().join("demo");
        let first = run(parent, id, &request(), fake_clone).unwrap();
        assert_eq!(first, expected);
        let replay = run(parent, id, &request(), |_| panic!("cloned again")).unwrap();
        assert_eq!(first, replay);
        let mut changed = request();
        changed.clone_url = "https://github.com/different/demo.git".into();
        assert!(run(parent, id, &changed, |_| panic!("changed request")).is_err());
        std::fs::remove_file(first.join(".git/config")).unwrap();
        std::fs::remove_dir(first.join(".git")).unwrap();
        assert_eq!(
            run(parent, id, &request(), |_| panic!("lost checkout")),
            Err(CloneError::Partial)
        );
    }

    #[test]
    fn replay_does_not_open_an_unrelated_repository_at_the_old_path() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(tmp.path()).unwrap();
        let id = Some("clone-replaced");
        let first = run(parent, id, &request(), fake_clone).unwrap();
        std::fs::rename(&first, parent.join("moved")).unwrap();
        let replacement = fake_clone(parent).unwrap();
        let config = replacement.join(".git/config");
        let other = "[remote \"origin\"]\nurl = https://github.com/another/demo.git\n";
        std::fs::write(&config, other).unwrap();
        assert_eq!(
            run(parent, id, &request(), |_| panic!("unexpected retry")),
            Err(CloneError::Exists)
        );
        assert_eq!(std::fs::read_to_string(config).unwrap(), other);
    }

    #[test]
    fn a_confirmed_failure_keeps_its_recovery_and_a_new_attempt_can_succeed() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(tmp.path()).unwrap();
        let result = run(parent, Some("clone-first"), &request(), |_| {
            Err(CloneError::Offline)
        });
        assert_eq!(result, Err(CloneError::Offline));
        assert!(run(parent, Some("clone-next"), &request(), fake_clone).is_ok());
    }

    #[test]
    fn malformed_operation_keys_cannot_supply_receipt_paths() {
        let mut headers = HeaderMap::new();
        assert_eq!(identity(&headers), Ok(None));
        headers.insert("idempotency-key", HeaderValue::from_static("../bad"));
        assert_eq!(identity(&headers), Err(CloneError::Invalid));
        let id = "facade01-cafe-43ab-874a-010203040506";
        headers.insert("idempotency-key", HeaderValue::from_static(id));
        assert_eq!(identity(&headers), Ok(Some(format!("clone-{id}"))));
    }
}
