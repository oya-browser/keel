//! Whether a folder is trusted, and which folder says so.
//!
//! Trust can cover the folders inside the one it was given to. The nearest explicit decision
//! wins: a folder the person stopped trusting stays refused under a trusted parent, by path, so
//! deleting it and cloning again does not bring the trust back.

use super::*;

/// Who decided.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Trust {
    /// This folder itself was trusted.
    Own,
    /// A folder above it was, together with everything inside.
    Inherited,
    /// The person stopped trusting it, or a folder above it.
    Refused,
    /// Nobody has said.
    #[default]
    None,
}

/// The answer for one folder.
#[derive(Default)]
pub struct Decision {
    pub trust: Trust,
    /// The folder the decision was made about.
    pub folder: Option<Utf8PathBuf>,
    /// What automatic work was authorised under. It changes with every decision, so work queued
    /// before one never runs after it.
    pub stamp: Option<String>,
}

impl Decision {
    pub fn trusted(&self) -> bool {
        matches!(self.trust, Trust::Own | Trust::Inherited)
    }
}

pub fn decide(repo: &Utf8Path) -> Decision {
    let Ok(real) = keel_workspace::Real::real(repo) else {
        return Decision::default();
    };
    let own = read(&real);
    if refused(&real, &own) {
        return Decision {
            trust: Trust::Refused,
            folder: Some(real),
            stamp: None,
        };
    }
    if own.trusted {
        return Decision {
            trust: Trust::Own,
            // The plain number every schedule already holds.
            stamp: (own.trust_revision != 0).then(|| own.trust_revision.to_string()),
            folder: Some(real),
        };
    }
    let mut above = real.parent().map(inherited).unwrap_or_default();
    // The folder's own generation too, or "stop trusting here, then trust again" would revive
    // work that was queued before it.
    if let Some(stamp) = &mut above.stamp {
        stamp.push_str(&format!(":{}", own.trust_revision));
    }
    above
}

/// What a folder directly inside `parent` would inherit.
pub fn inherited(parent: &Utf8Path) -> Decision {
    let Ok(real) = keel_workspace::Real::real(parent) else {
        return Decision::default();
    };
    for at in real.ancestors().take_while(|at| !too_wide(at)) {
        let stored = read(at);
        if refused(at, &stored) {
            return Decision {
                trust: Trust::Refused,
                folder: Some(at.to_owned()),
                stamp: None,
            };
        }
        if stored.trusted && stored.covers.is_some() && stored.covers == birth(at) {
            return Decision {
                trust: Trust::Inherited,
                folder: Some(at.to_owned()),
                stamp: key_of(at)
                    .ok()
                    .filter(|_| stored.trust_revision != 0)
                    .map(|key| format!("{key}:{}", stored.trust_revision)),
            };
        }
    }
    Decision::default()
}

/// The home folder, anything holding it, and a disk's root: trusting everything inside one would
/// trust the person's own files, and this store with them.
fn too_wide(folder: &Utf8Path) -> bool {
    let home = keel_workspace::home().and_then(|h| keel_workspace::Real::real(h.as_path()).ok());
    folder.parent().is_none() || home.is_some_and(|home| home.starts_with(folder))
}

/// When a folder was made. An inode number is handed out again once a folder is deleted, so the
/// identity alone would let the next folder at that path inherit what was said about the last.
fn birth(folder: &Utf8Path) -> Option<String> {
    let born = super::born(&std::fs::metadata(folder).ok()?);
    (!born.is_empty()).then_some(born)
}

/// The same refusal kept by the folder itself, so moving or renaming it, or a folder above it,
/// does not bring the trust back. `None` where the disk does not say when a folder was made.
fn refusal_of_folder(real: &Utf8Path) -> Option<Utf8PathBuf> {
    let metadata = std::fs::metadata(real).ok()?;
    let identity = private::identity(real, &metadata).ok()?;
    let name = Sha256::digest(format!("{identity}\0{}", birth(real)?).as_bytes());
    Some(permissions_dir().ok()?.join(format!("{name:x}.refused")))
}

/// Lower case, because `App` cloned again as `app` is the same folder on a Mac and on Windows.
fn refusal_file(real: &Utf8Path) -> Result<Utf8PathBuf, String> {
    let name = Sha256::digest(real.as_str().to_lowercase().as_bytes());
    Ok(permissions_dir()?.join(format!("{name:x}.refused")))
}

fn refused(real: &Utf8Path, stored: &Stored) -> bool {
    // A store with a generation and no trust is one that was withdrawn before refusals existed.
    (!stored.trusted && stored.trust_revision != 0)
        || refusal_file(real)
            .ok()
            .into_iter()
            .chain(refusal_of_folder(real))
            .any(|file| std::fs::symlink_metadata(file).is_ok())
}

/// Trust `repo`, or stop. `covers` includes every folder inside it, now and later.
pub fn set(repo: &Utf8Path, on: bool, covers: bool) -> Result<(), String> {
    let real = keel_workspace::Real::real(repo).map_err(|e| e.to_string())?;
    if on && covers && too_wide(&real) {
        return Err(format!(
            "Oya Factory can't trust everything in {real}. It holds your personal files and Oya Factory's own permission settings. Trust a project, or a folder of projects, instead."
        ));
    }
    let covers = if on && covers {
        Some(birth(&real).ok_or("This disk doesn't record when folders were made, so trust here can't include the folders inside.")?)
    } else {
        None
    };
    let _acceptance = acceptance_lease(&real)?;
    let mut entropy = [0; std::mem::size_of::<u64>()];
    getrandom::fill(&mut entropy).map_err(|_| "Could not create a fresh trust generation.")?;
    let generation = u64::from_ne_bytes(entropy).max(1);
    let refusals = std::iter::once(refusal_file(&real)?).chain(refusal_of_folder(&real));
    if !on {
        // First, so a failure after it leaves the folder refused rather than trusted.
        store_path(&real)?;
        let mut options = std::fs::OpenOptions::new();
        options.create(true).truncate(false).write(true);
        private::no_follow(&mut options);
        for refusal in refusals.clone() {
            options.open(refusal).map_err(|e| e.to_string())?;
        }
    }
    update(&real, |stored| {
        if stored.trusted != on || stored.trust_revision == 0 {
            stored.trust_revision = generation;
        }
        stored.trusted = on;
        if !on || covers.is_some() {
            stored.covers = covers;
        }
    })?;
    if on {
        for refusal in refusals {
            match std::fs::remove_file(refusal) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                _ => {}
            }
        }
    }
    Ok(())
}

/// Take a refusal's path along when Oya Factory itself moves the folder. The folder's own record
/// already moved with it; this is what still holds after a later delete and clone.
pub(super) fn carry_refusal(from: &Utf8Path, to: &Utf8Path) -> Result<(), String> {
    let old = refusal_file(from)?;
    if std::fs::symlink_metadata(&old).is_err() {
        return Ok(());
    }
    let to = keel_workspace::Real::real(to).map_err(|e| e.to_string())?;
    std::fs::rename(old, refusal_file(&to)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of projects with one project inside.
    fn folders() -> (tempfile::TempDir, Utf8PathBuf, Utf8PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let top = Utf8PathBuf::from_path_buf(dir.path().canonicalize().unwrap()).unwrap();
        let all = top.join("all");
        let app = all.join("App");
        std::fs::create_dir_all(&app).unwrap();
        (dir, all, app)
    }

    #[test]
    fn a_clone_inside_a_covering_folder_is_trusted_and_allow_rules_are_not_inherited() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        remember(&all, "Bash(sh *)", "project", None).unwrap();
        let said = decide(&app);
        assert_eq!(
            (said.trust, said.folder),
            (
                Trust::Inherited,
                keel_workspace::Real::real(all.as_path()).ok()
            )
        );
        assert!(trusted(&app) && load(&app).is_empty());
        let later = all.join("later/deep");
        std::fs::create_dir_all(&later).unwrap();
        assert!(trusted(&later));
    }

    #[test]
    fn a_grant_from_before_covers_only_its_own_folder() {
        let (_d, all, app) = folders();
        set_trusted(&all, true).unwrap();
        assert!(trusted(&all) && !trusted(&app));
    }

    #[test]
    fn a_refusal_survives_a_reclone_and_a_change_of_case() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        set(&app, false, false).unwrap();
        assert_eq!(decide(&app).trust, Trust::Refused);
        std::fs::remove_dir_all(&app).unwrap();
        let again = all.join("app");
        std::fs::create_dir_all(again.join("inner")).unwrap();
        assert!(!trusted(&again) && !trusted(&again.join("inner")));
        assert!(trusted(&all));
    }

    #[test]
    fn a_refusal_moves_with_the_folder_and_with_the_ones_above_it() {
        let (_d, all, app) = folders();
        let inner = app.join("vendor");
        std::fs::create_dir(&inner).unwrap();
        set(&all, true, true).unwrap();
        set(&inner, false, false).unwrap();
        std::fs::rename(&app, all.join("moved")).unwrap();
        assert!(trusted(&all.join("moved")));
        assert!(!trusted(&all.join("moved/vendor")));
        set(&all.join("moved/vendor"), true, true).unwrap();
        assert!(trusted(&all.join("moved/vendor")));
    }

    #[test]
    fn the_nearest_decision_wins() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        set(&all, false, false).unwrap();
        assert!(!trusted(&app));
        set(&app, true, true).unwrap();
        assert_eq!(decide(&app).trust, Trust::Own);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_a_trusted_folder_inherits_nothing() {
        let (_d, all, _) = folders();
        let outside = all.with_file_name("outside");
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, all.join("link")).unwrap();
        set(&all, true, true).unwrap();
        assert!(!trusted(&all.join("link")));
    }

    #[test]
    fn a_recreated_parent_covers_nothing() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        std::fs::remove_dir_all(&all).unwrap();
        std::fs::create_dir_all(&app).unwrap();
        assert!(!trusted(&app));
    }

    #[test]
    fn withdrawing_a_parent_or_a_child_changes_the_stamp_queued_work_holds() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        let first = trust_stamp(&app).unwrap();
        set(&all, false, false).unwrap();
        assert_eq!(trust_stamp(&app), None);
        set(&all, true, true).unwrap();
        let second = trust_stamp(&app).unwrap();
        assert_ne!(first, second);
        set(&app, false, false).unwrap();
        set(&app, true, true).unwrap();
        assert_ne!(trust_stamp(&app).unwrap(), second);
    }

    #[test]
    fn a_parent_is_not_withdrawn_while_a_child_starts_work() {
        let (_d, all, app) = folders();
        set(&all, true, true).unwrap();
        let held = acceptance_lease(&app).unwrap();
        let sibling = all.join("other");
        std::fs::create_dir(&sibling).unwrap();
        assert!(acceptance_lease(&sibling).is_ok(), "siblings do not wait");
        assert!(set(&all, false, false).is_err());
        drop(held);
        // Nor is a folder between the two.
        let deep = app.join("deep");
        std::fs::create_dir(&deep).unwrap();
        let held = acceptance_lease(&deep).unwrap();
        assert!(set(&app, false, false).is_err());
        drop(held);
        set(&all, false, false).unwrap();
    }

    #[test]
    fn everything_the_person_owns_is_never_trusted_at_once() {
        let home = keel_workspace::home().unwrap();
        assert!(set(&home, true, true).is_err());
        assert!(too_wide(Utf8Path::new("/")));
    }
}
