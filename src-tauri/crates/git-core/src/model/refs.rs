use super::RefKind;
use serde::{Deserialize, Serialize};

/// A branch, remote branch or tag.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ref {
    /// `refs/heads/main`, `refs/remotes/origin/main`, `refs/tags/v1.0`.
    pub full_name: String,
    /// Display name with the namespace stripped.
    pub short_name: String,
    pub kind: RefKind,
    pub oid: String,
    /// For an annotated tag, the commit it ultimately points at.
    pub peeled_oid: Option<String>,
    pub upstream: Option<Upstream>,
    /// True for the branch currently checked out here.
    pub is_head: bool,
    /// Remote name, for a remote branch.
    pub remote: Option<String>,
    /// Set when another worktree has this branch checked out, which blocks
    /// checking it out or deleting it here.
    pub worktree_path: Option<String>,
    /// Target of a symbolic ref such as `refs/remotes/origin/HEAD`.
    pub symref_target: Option<String>,
    pub committer_time: i64,
    pub subject: String,
}

impl Ref {
    /// The commit this ref resolves to, following an annotated tag.
    pub fn target_oid(&self) -> &str {
        self.peeled_oid.as_deref().unwrap_or(&self.oid)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upstream {
    pub full_name: String,
    pub remote: String,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream branch no longer exists on the remote.
    pub gone: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub fetch_url: String,
    /// Set only when `pushurl` differs from the fetch url.
    pub push_url: Option<String>,
}

/// One entry of the stash reflog.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub oid: String,
    /// Position in the reflog; `stash@{index}`.
    pub index: u32,
    pub ref_name: String,
    /// The commit the stash was taken from, which is where the graph hangs it.
    pub base_oid: String,
    pub message: String,
    pub time: i64,
}
