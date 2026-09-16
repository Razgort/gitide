use serde::{Deserialize, Serialize};

/// Identity and layout of an open repository.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    /// Canonical worktree path, also the handle used by every other command.
    pub id: String,
    /// Worktree root.
    pub path: String,
    /// Last path segment, for display.
    pub name: String,
    /// This worktree's `.git` directory.
    pub git_dir: String,
    /// The shared `.git` of the main worktree, which differs for linked ones.
    pub common_dir: String,
    pub is_bare: bool,
    pub is_linked_worktree: bool,
    pub head: HeadState,
}

/// Where HEAD points. `Unborn` is a fresh repository whose branch has no
/// commit yet, which most commands have to special-case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum HeadState {
    Branch { name: String, oid: String },
    Detached { oid: String },
    Unborn { name: String },
}

impl HeadState {
    pub fn oid(&self) -> Option<&str> {
        match self {
            HeadState::Branch { oid, .. } | HeadState::Detached { oid } => Some(oid),
            HeadState::Unborn { .. } => None,
        }
    }

    pub fn branch_name(&self) -> Option<&str> {
        match self {
            HeadState::Branch { name, .. } | HeadState::Unborn { name } => Some(name),
            HeadState::Detached { .. } => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub name: String,
    pub email: String,
    /// Unix seconds.
    pub time: i64,
}

/// What changed on disk, so the frontend refreshes only what it must.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    /// A tracked or untracked file in the worktree.
    Worktree,
    /// The index was rewritten.
    Index,
    /// A branch, tag or remote ref moved.
    Refs,
    /// HEAD itself moved.
    Head,
    /// A merge, rebase, cherry-pick or revert started, advanced or ended.
    Operation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanged {
    pub repo_id: String,
    pub kinds: Vec<ChangeKind>,
}
