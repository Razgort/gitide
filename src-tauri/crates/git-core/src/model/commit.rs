use super::Signature;
use serde::{Deserialize, Serialize};

/// One commit as the graph and the detail pane need it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub oid: String,
    /// First parent first; more than one means a merge, none means a root.
    pub parents: Vec<String>,
    pub author: Signature,
    pub committer: Signature,
    pub subject: String,
    pub body: String,
    /// Branches, tags and HEAD pointing at this commit.
    pub refs: Vec<RefDecoration>,
}

impl Commit {
    pub fn is_merge(&self) -> bool {
        self.parents.len() > 1
    }

    pub fn short_oid(&self) -> String {
        self.oid.chars().take(7).collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefDecoration {
    pub kind: RefKind,
    /// Display name: `main`, `origin/main`, `v1.2.0`.
    pub name: String,
    /// True when HEAD points here, whether through a branch or detached.
    pub is_head: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    LocalBranch,
    RemoteBranch,
    Tag,
    Stash,
    /// A detached HEAD, which decorates a commit without naming a branch.
    Head,
}

/// A page of the commit log.
///
/// `generation` identifies the ref set the page was computed from. Paging with
/// `--skip` is only consistent while that set is unchanged, so a page whose
/// generation no longer matches is reported `stale` and the UI reloads from
/// the start rather than silently stitching two different histories together.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    pub generation: String,
    pub offset: u32,
    /// Total reachable commits, for the scrollbar.
    pub total: u32,
    pub commits: Vec<Commit>,
    pub has_more: bool,
    pub stale: bool,
}

/// A commit with the files it touched.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub commit: Commit,
    /// For a merge, the parent the file list was computed against.
    pub compared_to: Option<String>,
    pub files: Vec<ChangedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub orig_path: Option<String>,
    pub change: ChangeStatus,
    pub rename_score: Option<u8>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChangeStatus {
    Added,
    Copied,
    Deleted,
    Modified,
    Renamed,
    TypeChanged,
    Unmerged,
    Unknown,
}

impl ChangeStatus {
    /// Decode a `--name-status` letter.
    pub fn from_code(code: u8) -> Self {
        match code {
            b'A' => ChangeStatus::Added,
            b'C' => ChangeStatus::Copied,
            b'D' => ChangeStatus::Deleted,
            b'M' => ChangeStatus::Modified,
            b'R' => ChangeStatus::Renamed,
            b'T' => ChangeStatus::TypeChanged,
            b'U' => ChangeStatus::Unmerged,
            _ => ChangeStatus::Unknown,
        }
    }

    /// True for the two statuses that carry a second path.
    pub fn has_source_path(self) -> bool {
        matches!(self, ChangeStatus::Renamed | ChangeStatus::Copied)
    }
}
