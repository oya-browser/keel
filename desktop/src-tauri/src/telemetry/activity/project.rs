//! Resolve the common Git directory locally. Only its installation-scoped HMAC leaves memory.
use ring::hmac;
use std::path::{Path, PathBuf};

const POINTER_LIMIT: u64 = 8192;

fn pointer(path: &Path) -> Option<String> {
    use std::io::Read;
    let info = path.symlink_metadata().ok()?;
    if !info.is_file() || info.len() > POINTER_LIMIT {
        return None;
    }
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(POINTER_LIMIT + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() <= POINTER_LIMIT as usize).then(|| text.trim().to_owned())
}

/// Main checkouts and linked worktrees share one canonical directory. Ambiguous Git
/// metadata leaves project coverage unknown instead of sending a guess.
pub(super) fn common(root: &Path) -> Option<PathBuf> {
    let dot = root.join(".git");
    if dot.is_dir() {
        return dot.canonicalize().ok();
    }
    if !dot.try_exists().ok()? {
        return root.canonicalize().ok();
    }
    let dir = root.join(pointer(&dot)?.strip_prefix("gitdir: ")?);
    let target = dir.join("commondir");
    let common = if target.try_exists().ok()? {
        dir.join(pointer(&target)?)
    } else {
        dir
    };
    common.canonicalize().ok().filter(|p| p.is_dir())
}

/// Bind project identities to one opt-in lifetime without storing paths or repo names.
pub(super) fn digest(key: &[u8], common: &Path) -> String {
    let signer = hmac::Key::new(hmac::HMAC_SHA256, key);
    let tag = hmac::sign(&signer, common.as_os_str().as_encoded_bytes());
    tag.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_worktrees_count_once_per_installation() {
        let repo = tempfile::tempdir().unwrap();
        let linked = tempfile::tempdir().unwrap();
        let dir = repo.path().join(".git/worktrees/branch");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("commondir"), "../..\n").unwrap();
        std::fs::write(
            linked.path().join(".git"),
            format!("gitdir: {}\n", dir.display()),
        )
        .unwrap();
        let a = common(repo.path()).unwrap();
        let b = common(linked.path()).unwrap();
        assert_eq!(digest(b"install1", &a), digest(b"install1", &b));
        assert_ne!(digest(b"install1", &a), digest(b"install2", &b));
    }
}
