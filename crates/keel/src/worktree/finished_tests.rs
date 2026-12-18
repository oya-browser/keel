//! Inject changes between merge, worktree removal and ref deletion without racing a timer.
use super::*;
use crate::worktree::{create, finish, is_branch, tests::repo};
use camino::Utf8PathBuf;

fn merged(root: &Utf8Path) -> (Utf8PathBuf, Lane<'static>) {
    let path = Utf8PathBuf::from(create(root, "feature").unwrap().path);
    std::fs::write(path.join("edit"), "initial").unwrap();
    let lane = Lane::capture(root, &path, "main", "keel/feature", "change").unwrap();
    git(root, &["merge", "--no-ff", "-qm", "done", &lane.tip]).unwrap();
    (path, lane)
}

#[test]
fn finish_commits_even_when_the_base_defaults_to_no_commit() {
    let (_dir, root) = repo();
    git(
        &root,
        &["config", "branch.main.mergeOptions", "--no-commit"],
    )
    .unwrap();
    let path = Utf8PathBuf::from(create(&root, "feature").unwrap().path);
    std::fs::write(path.join("edit"), "finished").unwrap();
    assert_eq!(finish(&root, "feature", "merge").unwrap(), None);
    assert_eq!(git(&root, &["show", "HEAD:edit"]).unwrap(), "finished");
    assert!(git(&root, &["rev-parse", "--verify", "MERGE_HEAD"]).is_err());
    assert!(!path.exists());
}

#[test]
fn another_commit_preserves_the_branch_and_checkout() {
    let (_dir, root) = repo();
    let (path, lane) = merged(&root);
    std::fs::write(path.join("edit"), "later").unwrap();
    commit_all(&path, "later").unwrap();
    assert!(lane.cleanup(&root, &path).unwrap().contains("changed"));
    assert_eq!(std::fs::read_to_string(path.join("edit")).unwrap(), "later");
    assert_ne!(head(&root, lane.branch).unwrap(), lane.tip);
}

#[test]
fn an_uncommitted_edit_during_the_merge_prevents_removal() {
    let (_dir, root) = repo();
    let (path, lane) = merged(&root);
    std::fs::write(path.join("draft"), "unsaved").unwrap();
    assert!(lane.cleanup(&root, &path).unwrap().contains("checkout"));
    assert_eq!(
        std::fs::read_to_string(path.join("draft")).unwrap(),
        "unsaved"
    );
    assert!(is_branch(&root, lane.branch));
}

#[test]
fn a_changed_base_or_lane_after_verification_aborts_the_whole_transaction() {
    let (_dir, root) = repo();
    let (path, lane) = merged(&root);
    let base = lane.verified_base(&root).unwrap();
    git(&root, &["worktree", "remove", path.as_str()]).unwrap();
    git(&root, &["commit", "--allow-empty", "-qm", "another commit"]).unwrap();
    assert!(lane.delete_tip(&root, &base).is_err());
    assert_eq!(head(&root, lane.branch).unwrap(), lane.tip);
    let current = head(&root, lane.base).unwrap();
    git(&root, &["branch", "-f", lane.branch, &current]).unwrap();
    assert!(lane.delete_tip(&root, &current).is_err());
    assert_eq!(head(&root, lane.branch).unwrap(), current);
}

#[test]
fn a_second_checkout_keeps_its_branch() {
    let (_dir, root) = repo();
    let (path, lane) = merged(&root);
    git(
        &root,
        &["worktree", "add", "-q", "--force", "other", lane.branch],
    )
    .unwrap();
    assert!(lane.cleanup(&root, &path).is_some());
    assert_eq!(head(&root, lane.branch).unwrap(), lane.tip);
}

#[test]
fn an_unrelated_checkout_is_never_committed_by_finish() {
    let (_dir, root) = repo();
    let path = Utf8PathBuf::from(create(&root, "feature").unwrap().path);
    git(&path, &["switch", "-qc", "replacement"]).unwrap();
    std::fs::write(path.join("draft"), "untouched").unwrap();
    assert!(finish(&root, "feature", "wrong branch").is_err());
    assert_eq!(git(&path, &["status", "--porcelain"]).unwrap(), "?? draft");
    assert!(is_branch(&root, "keel/feature"));
}
