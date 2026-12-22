//! One home-relative workspace policy is shared by the daemon and native desktop shell.
use std::path::{Path, PathBuf};

/// KEEL_HOME redirects Keel lookups for isolated QA; subprocess HOME remains unchanged.
pub fn home() -> Option<PathBuf> {
    std::env::var_os("KEEL_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .or_else(std::env::home_dir)
}
/// Where new projects and clones go: the folder the person chose, else the standard one. Resolved
/// without creating anything; opening or cancelling a form must leave the disk untouched. Read
/// from the file each time, so every project's daemon follows a change at once.
pub fn projects() -> Result<PathBuf, String> {
    let home = home();
    Ok(match chosen(home.as_deref())?.path {
        Some(path) => path,
        None => from_home(home.as_deref())?,
    })
}

/// The person's choice, in `~/.keel/workspace.json`. Its own file, because an older version
/// rewriting `state.json` drops what it does not know.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Chosen {
    #[serde(default)]
    path: Option<PathBuf>,
    /// Workspaces used before this one. Projects in them stay, and are not offered a move.
    #[serde(default)]
    former: Vec<PathBuf>,
}

const FILE: &str = "workspace.json";

fn chosen(home: Option<&Path>) -> Result<Chosen, String> {
    let Some(file) = home.map(|h| h.join(".keel").join(FILE)) else {
        return Ok(Chosen::default());
    };
    match std::fs::read(&file) {
        Ok(body) => serde_json::from_slice(&body).map_err(|_| {
            "The saved default workspace can't be read. Choose it again in Settings.".into()
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Chosen::default()),
        Err(e) => Err(format!("The saved default workspace can't be read: {e}")),
    }
}

/// Make `path` the default workspace, or go back to the standard one with `None`.
pub fn choose(home: &Path, path: Option<&Path>) -> Result<(), String> {
    let keel = home.join(".keel");
    if let Some(path) = path {
        let real =
            std::fs::canonicalize(path).map_err(|_| format!("Can't find {}.", path.display()))?;
        let is = |of: &Path| std::fs::canonicalize(of).is_ok_and(|of| of == real);
        let ours = std::fs::canonicalize(&keel).is_ok_and(|keel| real.starts_with(keel));
        if !path.is_absolute() || !real.is_dir() || real.parent().is_none() || is(home) || ours {
            return Err(format!(
                "{} can't be the default workspace. Choose a folder for projects.",
                path.display()
            ));
        }
        // Asked of the disk rather than of permission bits, which do not say on Windows.
        tempfile_in(&real)
            .map_err(|e| format!("Oya Factory can't make folders in {}: {e}", path.display()))?;
    }
    // A choice that cannot be read is what this replaces, so it is not a reason to refuse.
    let mut saved = chosen(Some(home)).unwrap_or_default();
    if let Some(before) = saved.path.take()
        && !saved.former.contains(&before)
    {
        saved.former.push(before);
    }
    saved.path = path.map(Path::to_owned);
    let body = serde_json::to_vec_pretty(&saved).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&keel).map_err(|e| e.to_string())?;
    let next = keel.join(format!("{FILE}.{}", std::process::id()));
    std::fs::write(&next, body)
        .and_then(|()| std::fs::rename(&next, keel.join(FILE)))
        .map_err(|e| e.to_string())
}

/// Make a folder there and take it away again.
fn tempfile_in(dir: &Path) -> std::io::Result<()> {
    let probe = dir.join(format!(".oya-factory-{}", std::process::id()));
    std::fs::create_dir(&probe)?;
    std::fs::remove_dir(&probe)
}

/// Whether `folder` is in a workspace: this one, the standard one, or one used before. Both
/// sides are resolved, and a workspace that does not exist holds nothing.
pub fn holds(home: Option<&Path>, folder: &Path) -> bool {
    let Ok(folder) = std::fs::canonicalize(folder) else {
        return false;
    };
    let saved = chosen(home).unwrap_or_default();
    saved
        .former
        .into_iter()
        .chain(saved.path)
        .chain(from_home(home).ok())
        .filter_map(|at| std::fs::canonicalize(at).ok())
        .any(|at| folder.starts_with(at))
}
/// Injectable home resolution keeps scratch tests independent of the user's real project directory.
pub fn from_home(home: Option<&Path>) -> Result<PathBuf, String> {
    let home = home
        .filter(|p| p.is_absolute())
        .ok_or("No absolute home directory is available. Choose a project location.")?;
    Ok(home.join("Dev").join("KeelWorkspace"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolving_a_default_location_does_not_create_it() {
        let temp = tempfile::tempdir().unwrap();
        let root = from_home(Some(temp.path())).unwrap();
        assert_eq!(root, temp.path().join("Dev").join("KeelWorkspace"));
        assert!(!root.exists());
        assert!(from_home(None).is_err());
        assert!(from_home(Some(Path::new("relative"))).is_err());
    }

    #[test]
    fn a_chosen_workspace_is_used_and_the_one_before_still_counts() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        let (one, two) = (home.join("one"), home.join("two"));
        for dir in [&one, &two] {
            std::fs::create_dir_all(dir.join("app")).unwrap();
        }
        choose(home, Some(&one)).unwrap();
        assert_eq!(chosen(Some(home)).unwrap().path.as_ref(), Some(&one));
        choose(home, Some(&two)).unwrap();
        assert!(holds(Some(home), &one.join("app")) && holds(Some(home), &two.join("app")));
        assert!(!holds(Some(home), home));
        choose(home, None).unwrap();
        assert!(chosen(Some(home)).unwrap().path.is_none());
        assert_eq!(
            std::fs::read_dir(&two).unwrap().count(),
            1,
            "left as it was"
        );
    }
    #[test]
    fn a_folder_that_cannot_hold_projects_is_refused_and_a_damaged_choice_is_not_guessed_at() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        std::fs::create_dir_all(home.join(".keel")).unwrap();
        for wrong in [
            home,
            &home.join("missing"),
            &home.join(".keel"),
            Path::new("/"),
        ] {
            assert!(choose(home, Some(wrong)).is_err(), "{}", wrong.display());
        }
        std::fs::write(home.join(".keel").join(FILE), "{").unwrap();
        assert!(chosen(Some(home)).is_err());
        choose(home, None).unwrap();
        assert!(chosen(Some(home)).is_ok());
    }
}
