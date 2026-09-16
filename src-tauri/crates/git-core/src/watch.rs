//! Watching a repository for changes.
//!
//! The classification is the whole point: git rewrites files inside `.git`
//! constantly, and forwarding all of that would refresh the UI dozens of times
//! per second. Only the paths that change what the user sees are reported, and
//! they are coalesced into one notification per burst.

use crate::model::ChangeKind;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Wait this long after the last event before reporting a burst.
pub const DEBOUNCE: Duration = Duration::from_millis(300);
/// Never report more often than this under continuous churn.
pub const MAX_RATE: Duration = Duration::from_secs(1);

/// Decide what a changed path means, or `None` when it is noise.
///
/// `git_dir` and `common_dir` are absolute; anything outside them is treated
/// as a worktree change.
pub fn classify(path: &Path, git_dir: &Path, common_dir: &Path) -> Option<ChangeKind> {
    let relative = relative_to(path, git_dir).or_else(|| relative_to(path, common_dir));

    let Some(rel) = relative else {
        // Outside the git directory: a worktree file. Skip anything living in
        // a nested repository's .git, which is not ours to report.
        if path
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
        {
            return None;
        }
        return Some(ChangeKind::Worktree);
    };

    let rel = rel.replace('\\', "/");
    let first = rel.split('/').next().unwrap_or("");

    // Lock files appear and vanish around every write; the real change is
    // reported separately when the final file lands.
    if rel.ends_with(".lock") {
        return None;
    }
    match first {
        "objects" | "logs" | "lfs" | "hooks" | "info" | "modules" => return None,
        _ => {}
    }
    match rel.as_str() {
        "ORIG_HEAD" | "FETCH_HEAD" | "COMMIT_EDITMSG" | "gitk.cache" | "shallow" => return None,
        "index" => return Some(ChangeKind::Index),
        "HEAD" | "packed-refs" => {
            return Some(if rel == "HEAD" {
                ChangeKind::Head
            } else {
                ChangeKind::Refs
            })
        }
        "MERGE_HEAD" | "MERGE_MSG" | "MERGE_MODE" | "CHERRY_PICK_HEAD" | "REVERT_HEAD"
        | "BISECT_LOG" | "AUTO_MERGE" => return Some(ChangeKind::Operation),
        _ => {}
    }
    if rel.starts_with("refs/") {
        return Some(ChangeKind::Refs);
    }
    if rel.starts_with("rebase-merge/") || rel.starts_with("rebase-apply/") {
        return Some(ChangeKind::Operation);
    }
    if rel.starts_with("worktrees/") {
        return Some(ChangeKind::Refs);
    }
    None
}

fn relative_to(path: &Path, base: &Path) -> Option<String> {
    path.strip_prefix(base)
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

/// Accumulates change kinds between notifications.
#[derive(Debug, Default)]
pub struct ChangeBatch {
    kinds: BTreeSet<ChangeKind>,
}

impl ChangeBatch {
    pub fn add(&mut self, kind: ChangeKind) {
        self.kinds.insert(kind);
    }

    pub fn is_empty(&self) -> bool {
        self.kinds.is_empty()
    }

    /// Take the accumulated kinds, leaving the batch empty.
    pub fn take(&mut self) -> Vec<ChangeKind> {
        std::mem::take(&mut self.kinds).into_iter().collect()
    }
}

/// Paths a watcher should observe for a repository.
pub fn watch_roots(worktree: &Path, git_dir: &Path, common_dir: &Path) -> Vec<PathBuf> {
    let mut roots = vec![worktree.to_path_buf()];
    // For a normal repository .git sits inside the worktree and is already
    // covered; a linked worktree keeps its git dir elsewhere.
    for dir in [git_dir, common_dir] {
        if !dir.starts_with(worktree) && !roots.contains(&dir.to_path_buf()) {
            roots.push(dir.to_path_buf());
        }
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs() -> (PathBuf, PathBuf, PathBuf) {
        let wt = PathBuf::from("C:/repo");
        let gd = PathBuf::from("C:/repo/.git");
        (wt, gd.clone(), gd)
    }

    #[test]
    fn ignores_lock_files_and_object_churn() {
        let (_wt, gd, cd) = dirs();
        for noisy in [
            "C:/repo/.git/index.lock",
            "C:/repo/.git/objects/ab/cdef",
            "C:/repo/.git/logs/HEAD",
            "C:/repo/.git/COMMIT_EDITMSG",
            "C:/repo/.git/FETCH_HEAD",
        ] {
            assert_eq!(
                classify(Path::new(noisy), &gd, &cd),
                None,
                "should ignore {noisy}"
            );
        }
    }

    #[test]
    fn classifies_the_paths_that_matter() {
        let (_wt, gd, cd) = dirs();
        let cases = [
            ("C:/repo/.git/index", ChangeKind::Index),
            ("C:/repo/.git/HEAD", ChangeKind::Head),
            ("C:/repo/.git/packed-refs", ChangeKind::Refs),
            ("C:/repo/.git/refs/heads/main", ChangeKind::Refs),
            ("C:/repo/.git/MERGE_HEAD", ChangeKind::Operation),
            ("C:/repo/.git/rebase-merge/msgnum", ChangeKind::Operation),
            ("C:/repo/src/app.ts", ChangeKind::Worktree),
        ];
        for (path, expected) in cases {
            assert_eq!(
                classify(Path::new(path), &gd, &cd),
                Some(expected),
                "for {path}"
            );
        }
    }

    #[test]
    fn skips_nested_repositories() {
        let (_wt, gd, cd) = dirs();
        assert_eq!(
            classify(Path::new("C:/repo/vendor/lib/.git/index"), &gd, &cd),
            None
        );
    }

    #[test]
    fn batches_deduplicate_kinds() {
        let mut batch = ChangeBatch::default();
        batch.add(ChangeKind::Worktree);
        batch.add(ChangeKind::Worktree);
        batch.add(ChangeKind::Index);
        let kinds = batch.take();
        assert_eq!(kinds.len(), 2);
        assert!(batch.is_empty());
    }

    #[test]
    fn linked_worktrees_add_their_git_dir_as_a_root() {
        let wt = PathBuf::from("C:/repo-wt");
        let gd = PathBuf::from("C:/repo/.git/worktrees/wt");
        let cd = PathBuf::from("C:/repo/.git");
        let roots = watch_roots(&wt, &gd, &cd);
        assert_eq!(roots.len(), 3);
        assert!(roots.contains(&wt));
    }
}
