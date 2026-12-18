//! Finish merges one local tip into its recorded base. A remote-tracking ref can
//! legitimately lag behind either one, so it cannot decide what is safe to remove.
use super::{commit_all, git};
use camino::Utf8Path;

/// Names are fixed before the merge. Any later progress on the lane must survive cleanup.
pub(super) struct Lane<'a> {
    base: &'a str,
    branch: &'a str,
    pub(super) tip: String,
}

impl<'a> Lane<'a> {
    /// Commit only the intended checkout and pin the exact commit handed to merge.
    pub(super) fn capture(
        root: &Utf8Path,
        path: &Utf8Path,
        base: &'a str,
        branch: &'a str,
        message: &str,
    ) -> Result<Self, String> {
        if base.is_empty() || base == branch || !owns_checkout(root, path, branch) {
            return Err(format!(
                "Check the checkout for “{branch}” in Git before merging."
            ));
        }
        commit_all(path, message)?;
        let tip = git(path, &["rev-parse", "--verify", "HEAD"])?;
        if !at_branch(root, base) || !at_branch(path, branch) || head(root, branch)? != tip {
            return Err("The checkout changed. Review the branches in Git before merging.".into());
        }
        Ok(Self { base, branch, tip })
    }

    /// Once merge succeeds, neither a new edit nor a cleanup error should suggest merging again.
    pub(super) fn cleanup(&self, root: &Utf8Path, path: &Utf8Path) -> Option<String> {
        let base = self.base;
        let branch = self.branch;
        let Ok(merged) = self.verified_base(root) else {
            return Some(format!(
                "Merge completed. Couldn’t verify “{branch}” in “{base}”. Review both branches in Git."
            ));
        };
        if !owns_checkout(root, path, branch) || head(root, branch).as_ref() != Ok(&self.tip) {
            return Some(format!(
                "Merged into “{base}”. The checkout for “{branch}” changed. Review it in Git."
            ));
        }
        // Git refuses a dirty, locked or otherwise occupied worktree. Never discard
        // edits made while the merge was running.
        if git(root, &["worktree", "remove", "--", path.as_str()]).is_err() {
            return Some(format!(
                "Merged into “{base}”. Couldn’t remove the checkout for “{branch}”. Check it for changes in Git."
            ));
        }
        if self.delete_tip(root, &merged).is_err() {
            return Some(format!(
                "Merged into “{base}”. Couldn’t confirm removal of “{branch}”. Review the local branch in Git."
            ));
        }
        if self.clear_config(root).is_err() {
            return Some(format!(
                "Merged into “{base}”. Check the local Git settings for “{branch}” before reusing that name."
            ));
        }
        None
    }

    fn verified_base(&self, root: &Utf8Path) -> Result<String, String> {
        let merged = head(root, self.base)?;
        git(
            root,
            &[
                "--no-replace-objects",
                "merge-base",
                "--is-ancestor",
                &self.tip,
                &merged,
            ],
        )?;
        Ok(merged)
    }

    fn delete_tip(&self, root: &Utf8Path, merged: &str) -> Result<(), String> {
        let reference = format!("refs/heads/{}", self.branch);
        let occupied = format!("branch {reference}");
        let trees = git(root, &["worktree", "list", "--porcelain", "-z"])?;
        if trees.split('\0').any(|field| field == occupied) {
            return Err("Another checkout uses this branch.".into());
        }
        // Compare both refs under a single Git transaction. Checking the OIDs and
        // then running branch -D would still allow deleting a newer commit.
        let input = format!(
            "verify refs/heads/{}\0{merged}\0delete {reference}\0{}\0",
            self.base, self.tip
        );
        crate::git::update_refs(root, input.as_bytes())
    }

    fn clear_config(&self, root: &Utf8Path) -> Result<(), String> {
        // update-ref leaves branch-local metadata behind. Preserve it if the name
        // has already been reused, including if the lookup itself failed.
        let reference = format!("refs/heads/{}", self.branch);
        if !git(root, &["for-each-ref", "--format=%(refname)", &reference])?.is_empty() {
            return Err("Branch name reused.".into());
        }
        let section = format!("branch.{}", self.branch);
        git(root, &["config", "--local", "--remove-section", &section]).map(|_| ())
    }
}

fn at_branch(path: &Utf8Path, branch: &str) -> bool {
    git(path, &["symbolic-ref", "--quiet", "HEAD"])
        .is_ok_and(|name| name == format!("refs/heads/{branch}"))
}

fn head(root: &Utf8Path, branch: &str) -> Result<String, String> {
    git(
        root,
        &[
            "show-ref",
            "--hash",
            "--verify",
            &format!("refs/heads/{branch}"),
        ],
    )
}

fn owns_checkout(root: &Utf8Path, path: &Utf8Path, branch: &str) -> bool {
    let common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    !path.is_symlink()
        && at_branch(path, branch)
        && git(root, &common).is_ok_and(|dir| git(path, &common).as_ref() == Ok(&dir))
}

#[cfg(test)]
#[path = "finished_tests.rs"]
mod tests;
