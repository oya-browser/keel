//! New projects start Empty and reserve their actual destination before scaffolding any files.
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::serve::AppState;
use keel_generator::cloudflare::{Template, scaffold};
mod location;
mod operations;
pub(crate) use location::parent as project_parent;
pub(crate) use operations::run as run_operation;

#[derive(Clone, Deserialize, Serialize)]
pub struct NewProject {
    /// Directory to create the project in.
    #[serde(default)]
    pub parent: String,
    /// Replaying this operation returns the same created project after a lost response.
    pub operation: Option<String>,
    #[serde(default)]
    pub name: String,
    /// `app` for the full three-folder stack, `empty` for just the agent scaffolding.
    pub template: Option<String>,
    /// Markdown appended to the generated CLAUDE.md: the architecture the person chose, so the
    /// agent reads the same plan they did.
    pub notes: Option<String>,
    /// The whole template catalogue as Markdown, for a blank project: written to
    /// `docs/PATTERNS.md` and pointed at from CLAUDE.md, so an agent starting from nothing has
    /// the same architectures to build from that the gallery shows.
    pub patterns: Option<String>,
    /// A working feature pack laid over the stack scaffold — real code for the template, so the
    /// project does something the minute it opens. See `stack::pack`.
    pub pack: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Created {
    pub name: String,
    pub path: String,
    /// Set when the files were written but `git init` could not run: what git said, so the form
    /// can say the project has no repository yet instead of failing a project that exists.
    /// Optional and skipped when absent, because receipts written before it must still replay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_failure: Option<String>,
}

/// `~` at the start of a path is the person's home folder.
pub(crate) fn expand(path: &str) -> String {
    match path.strip_prefix('~') {
        Some(rest) => keel_workspace::home()
            .map(String::from)
            .ok_or(std::env::VarError::NotPresent)
            .map(|h| format!("{h}{rest}"))
            .unwrap_or_else(|_| path.to_string()),
        None => path.to_string(),
    }
}

pub async fn create(
    State(state): State<Arc<AppState>>,
    Json(req): Json<NewProject>,
) -> Result<Json<Created>, (StatusCode, String)> {
    // A scaffold is a hundred file writes and a scan: off the executor.
    crate::serve::blocking(
        move || {
            if let Some(id) = req.operation.clone() {
                let parent =
                    project_parent(Some(&req.parent)).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                operations::run(&parent, &id, &req, || scaffold_project(&state, req.clone()))
            } else {
                scaffold_project(&state, req)
            }
        },
        Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            "the scaffold was cancelled".into(),
        )),
    )
    .await
    .map(Json)
}

fn scaffold_project(state: &AppState, req: NewProject) -> Result<Created, (StatusCode, String)> {
    scaffold_project_with(state, req, |root| {
        let mut init = crate::git::command(root);
        init.arg("init").arg("--quiet");
        crate::git::output(init)
    })
}

/// [`scaffold_project`] with the `git init` named, so a test can stand in a git that is missing
/// or broken without touching the machine's.
fn scaffold_project_with(
    state: &AppState,
    req: NewProject,
    init: impl FnOnce(&camino::Utf8Path) -> std::io::Result<std::process::Output>,
) -> Result<Created, (StatusCode, String)> {
    let bad = |m: &str| (StatusCode::BAD_REQUEST, m.to_string());

    match req.template.as_deref() {
        None | Some("empty") => Template::Empty,
        Some("app") => Template::App,
        Some("stack") => Template::Stack,
        Some(_) => return Err(bad("Unknown project template")),
    };
    let parent = project_parent(Some(&req.parent)).map_err(|e| bad(&e))?;
    let (name, root) = location::reserve(&parent, &req.name).map_err(|e| bad(&e))?;
    let req = NewProject { name, ..req };
    let failure_path = root.to_string();
    scaffold_reserved(state, req, root, init).map_err(|(status, error)| {
        (
            status,
            format!(
                "Project creation stopped at {failure_path}; partial files were preserved. {error}"
            ),
        )
    })
}

fn scaffold_reserved(
    state: &AppState,
    req: NewProject,
    root: camino::Utf8PathBuf,
    init: impl FnOnce(&camino::Utf8Path) -> std::io::Result<std::process::Output>,
) -> Result<Created, (StatusCode, String)> {
    let bad = |m: &str| (StatusCode::BAD_REQUEST, m.to_string());
    let template = match req.template.as_deref() {
        Some("app") => Template::App,
        Some("stack") => Template::Stack,
        _ => Template::Empty,
    };
    let mut files = scaffold(&req.name, template);
    if template == Template::Stack
        && let Some(pack) = req.pack.as_deref()
    {
        // A pack's file replaces the scaffold's at the same path; everything else is added.
        let packed = keel_generator::stack::pack(pack, &req.name);
        // A pack that brings its own CLAUDE.md is about the service; the stack's rules — the
        // gate, the seam, the production checklist — still apply, so they move to a file the
        // pack's CLAUDE.md points at rather than being lost.
        if packed.iter().any(|(p, _)| *p == "CLAUDE.md") {
            files.push((
                "docs/PRODUCTION.md",
                keel_generator::stack::claude_md(&req.name),
            ));
        }
        for (rel, body) in packed {
            files.retain(|(p, _)| *p != rel);
            files.push((rel, body));
        }
        // The pack's CLAUDE.md replaced the one `scaffold` gave the lifecycle to.
        for (rel, body) in files.iter_mut() {
            if *rel == "CLAUDE.md" {
                *body = keel_generator::team::with_guidance(body);
            }
        }
    }
    for (rel, body) in files {
        let path = root.join(rel);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| bad(&e.to_string()))?;
        }
        std::fs::write(&path, body).map_err(|e| bad(&e.to_string()))?;
    }

    // The deploy script is the one file that is useless without the executable bit.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for script in ["infra/deploy.sh", "k8s/scripts/env-to-secrets.sh"] {
            let p = root.join(script);
            if p.exists() {
                let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755));
            }
        }
    }

    if let Some(patterns) = req.patterns.as_deref().filter(|p| !p.trim().is_empty()) {
        std::fs::create_dir_all(root.join("docs")).map_err(|e| bad(&e.to_string()))?;
        std::fs::write(root.join("docs/PATTERNS.md"), patterns).map_err(|e| bad(&e.to_string()))?;
        let claude = root.join("CLAUDE.md");
        let mut body = std::fs::read_to_string(&claude).unwrap_or_default();
        body.push_str(
            "\n## Patterns\n\n`docs/PATTERNS.md` holds the architectures Keel's templates are built \
             from — APIs, job systems, agents (loop, graph, DAG), control and data planes, gateways \
             — each with components, request flow and the rules that keep it up. Before designing a \
             new component, find the closest pattern there and build to it; say which one you used.\n",
        );
        std::fs::write(&claude, body).map_err(|e| bad(&e.to_string()))?;
    }

    if let Some(notes) = req.notes.as_deref().filter(|n| !n.trim().is_empty()) {
        let claude = root.join("CLAUDE.md");
        let mut body = std::fs::read_to_string(&claude).unwrap_or_default();
        body.push_str("\n## Architecture\n\nChosen when the project was created. Build to it; change it here first if it has to change.\n\n");
        body.push_str(notes.trim());
        body.push('\n');
        std::fs::write(&claude, body).map_err(|e| bad(&e.to_string()))?;
    }

    // Finished by the same function the Fix button runs, so a new project already has everything
    // adopting would add — the production checklist derived from what was just written — and the
    // two cannot drift into disagreeing about what "the team" is.
    crate::review::adopt(&root).map_err(|e| bad(&e))?;

    // A repository from the start, so the diff view and the readiness scan both have a baseline.
    // A git that cannot run does not fail the project: on a Mac without the Command Line Tools
    // `/usr/bin/git` is a stub that exits non-zero, and refusing there left a half-made folder
    // and an error for a project whose files were all written. The app opens a folder with no
    // repository and its Git tab offers to make one, so the project is created and says why it
    // has none.
    let git_failure = match init(&root) {
        Ok(out) if out.status.success() => None,
        Ok(out) => Some(crate::git::failure(&out)),
        Err(e) => Some(format!("git could not be started: {e}")),
    };
    if git_failure.is_none() {
        first_commit(&root);
    } else {
        // Owed a repository: the first lane installs git (`install::needed` puts it before the
        // agent) and then `init_owed` makes it, so nobody has to know the folder had none.
        let _ = std::fs::create_dir_all(root.join(".keel"));
        let mut made = Vec::new();
        files_under(&root, &root, &mut made);
        let _ = std::fs::write(root.join(OWED), made.join("\n"));
    }

    state.set_repo(root.clone());
    Ok(Created {
        name: req.name,
        path: root.to_string(),
        git_failure,
    })
}

/// Commit what the project was made with. Without it the first turn's one file sits among the
/// template's fifty under Changes, and a lane cannot have its own branch: there is nothing to
/// branch from. Left uncommitted when it fails, which the Git panel shows.
fn first_commit(root: &camino::Utf8Path) {
    let _ = crate::worktree::checkpoint(root, "Create project");
}

/// Written into a project created while git could not run, naming the files it was made with;
/// `init_owed` makes the repository once it can. Under `.keel/`, Keel's own folder, so it is never mistaken for the person's.
const OWED: &str = ".keel/git-init-owed";

/// Make the repository a project was created without, now that git runs. Called after a lane
/// has installed what it needs; does nothing in a project that was not owed one, so a folder the
/// person chose to keep out of git stays that way. Blocking.
pub(crate) fn init_owed(repo: &camino::Utf8Path) {
    let owed = repo.join(OWED);
    if !owed.exists() || repo.join(".git").exists() || crate::git::available(repo).is_err() {
        return;
    }
    let mut init = crate::git::command(repo);
    init.arg("init").arg("--quiet");
    if crate::git::output(init).is_ok_and(|out| out.status.success()) {
        let untouched = as_made(repo, &owed);
        let _ = std::fs::remove_file(owed);
        let _ = crate::worktree::checkpoint_only(repo, "Create project", &untouched);
    }
}

/// The files the marker names that nobody has written since. The person may have worked here for
/// days before Git arrived, and their files are not part of creating the project.
fn as_made(repo: &camino::Utf8Path, owed: &camino::Utf8Path) -> Vec<String> {
    let written = |at: &camino::Utf8Path| std::fs::symlink_metadata(at)?.modified();
    let Ok(made) = written(owed) else {
        return Vec::new();
    };
    std::fs::read_to_string(owed)
        .unwrap_or_default()
        .lines()
        .filter(|path| written(&repo.join(path)).is_ok_and(|at| at <= made))
        .map(str::to_string)
        .collect()
}

/// Every file below `dir`, as a path from `root`.
fn files_under(root: &camino::Utf8Path, dir: &camino::Utf8Path, out: &mut Vec<String>) {
    for entry in dir.read_dir_utf8().into_iter().flatten().flatten() {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            files_under(root, entry.path(), out);
        } else if let Ok(path) = entry.path().strip_prefix(root) {
            out.push(path.as_str().replace('\\', "/"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use camino::Utf8Path;

    /// A failed git is reported with what git itself said, not only that it failed.
    #[cfg(unix)]
    #[test]
    fn a_failed_git_says_why() {
        let mut git = crate::git::command(Utf8Path::new("/"));
        git.args(["init", "--quiet", "--template=/nonexistent", "/dev/null/x"]);
        let out = crate::git::output(git).unwrap();
        assert!(!out.status.success());
        let said = crate::git::failure(&out);
        assert!(said.contains("exit status"), "{said}");
        assert!(said.contains(": "), "no stderr line in {said}");
    }

    /// Nothing of the template is left for the first turn to be lost in.
    fn assert_committed(root: &Utf8Path) {
        let git = |args: &[&str]| crate::git::run(root, args).unwrap();
        assert_eq!(git(&["log", "--format=%s"]).trim(), "Create project");
        assert_eq!(git(&["status", "--porcelain"]).trim(), "");
    }

    #[test]
    fn a_new_project_starts_with_its_files_committed() {
        let dir = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(dir.path()).unwrap().to_owned();
        for template in ["empty", "app", "stack"] {
            let req: NewProject = serde_json::from_value(
                serde_json::json!({"parent": parent, "name": template, "template": template}),
            )
            .unwrap();
            let made = scaffold_project(&AppState::new(parent.clone()), req).unwrap();
            assert_eq!(made.git_failure, None);
            assert_committed(Utf8Path::new(&made.path));
        }
    }

    /// A git that cannot run — missing, or Apple's stub before the Command Line Tools are
    /// installed — still leaves a whole project, with the reason it has no repository.
    #[test]
    fn a_scaffold_with_broken_git_still_creates_its_files() {
        let failing: [fn(&Utf8Path) -> std::io::Result<std::process::Output>; 2] = [
            |_| Err(std::io::Error::from(std::io::ErrorKind::NotFound)),
            // A git that runs and says no, on every OS: `/dev/null/x` is a path git can make on
            // Windows, and that stand-in passed there.
            |root| {
                let mut git = crate::git::command(root);
                git.arg("no-such-command");
                crate::git::output(git)
            },
        ];
        for init in failing {
            let dir = tempfile::tempdir().unwrap();
            let parent = Utf8Path::from_path(dir.path()).unwrap().to_owned();
            let state = AppState::new(parent.clone());
            let req: NewProject =
                serde_json::from_value(serde_json::json!({"parent": parent, "name": "demo"}))
                    .unwrap();
            let made = scaffold_project_with(&state, req, init).unwrap();
            let root = Utf8Path::new(&made.path);
            assert!(made.git_failure.is_some());
            assert!(root.join("CLAUDE.md").exists());
            assert!(!root.join(".git").exists());
            // Owed a repository, made once git runs — and only once.
            assert!(root.join(OWED).exists());
            init_owed(root);
            assert!(root.join(".git").exists());
            assert!(!root.join(OWED).exists());
            assert_committed(root);
        }
    }

    /// Days may pass before Git arrives, and what the person did meanwhile is theirs to commit.
    #[test]
    fn a_late_first_commit_leaves_the_persons_own_files() {
        let dir = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(dir.path()).unwrap().to_owned();
        let req: NewProject =
            serde_json::from_value(serde_json::json!({"parent": parent, "name": "demo"})).unwrap();
        let no_git = |_: &Utf8Path| Err(std::io::Error::from(std::io::ErrorKind::NotFound));
        let made = scaffold_project_with(&AppState::new(parent), req, no_git).unwrap();
        let root = Utf8Path::new(&made.path);
        std::thread::sleep(std::time::Duration::from_millis(50));
        std::fs::write(root.join("mine.txt"), "mine").unwrap();
        std::fs::write(root.join("README.md"), "mine").unwrap();
        init_owed(root);
        let git = |args: &[&str]| crate::git::run(root, args).unwrap();
        assert!(git(&["ls-files"]).contains("CLAUDE.md"));
        let left = git(&["status", "--porcelain"]);
        assert_eq!(left.lines().count(), 2, "{left}");
        assert!(left.contains("mine.txt") && left.contains("README.md"));
    }

    /// Receipts written before `git_failure` existed still replay.
    #[test]
    fn a_receipt_without_a_git_failure_still_reads() {
        let made: Created = serde_json::from_str(r#"{"name":"demo","path":"/tmp/demo"}"#).unwrap();
        assert!(made.git_failure.is_none());
        assert!(
            !serde_json::to_string(&made)
                .unwrap()
                .contains("git_failure")
        );
    }

    /// A scaffold ends where the Fix button would: adopting a fresh project changes nothing, for
    /// every template, so the two can never disagree about what "the team" is.
    #[test]
    fn a_fresh_scaffold_is_already_adopted() {
        for template in ["app", "empty", "stack"] {
            let dir = tempfile::tempdir().unwrap();
            let parent = Utf8Path::from_path(dir.path()).unwrap().to_owned();
            let state = AppState::new(parent.clone());
            let req = NewProject {
                parent: parent.to_string(),
                operation: None,
                name: "demo".into(),
                template: Some(template.into()),
                notes: None,
                patterns: None,
                pack: None,
            };
            let made = scaffold_project(&state, req).unwrap();
            let again = crate::review::adopt(Utf8Path::new(&made.path)).unwrap();
            assert!(
                again.written.is_empty(),
                "{template}: adopt wrote {:?}",
                again.written
            );
        }
    }
}

#[cfg(test)]
mod default_tests {
    use super::*;
    use camino::Utf8Path;
    #[test]
    fn omitted_names_and_templates_create_a_uniquely_named_empty_git_project() {
        let temp = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(temp.path()).unwrap();
        let state = AppState::new(parent.to_owned());
        let req: NewProject = serde_json::from_value(serde_json::json!({"parent":parent})).unwrap();
        let created = scaffold_project(&state, req).unwrap();
        let root = Utf8Path::new(&created.path);
        assert!(created.name.starts_with("project-"));
        assert!(root.join(".git").exists());
        assert!(root.join("CLAUDE.md").exists());
        assert!(!root.join("frontend").exists());
        assert!(!root.join("backend").exists());
    }
    #[test]
    fn unknown_templates_are_rejected_before_reserving_a_folder() {
        let temp = tempfile::tempdir().unwrap();
        let parent = Utf8Path::from_path(temp.path()).unwrap();
        let state = AppState::new(parent.to_owned());
        let req: NewProject = serde_json::from_value(
            serde_json::json!({"parent":parent,"name":"demo","template":"unknown"}),
        )
        .unwrap();
        assert!(scaffold_project(&state, req).is_err());
        assert!(!parent.join("demo").exists());
    }
}
