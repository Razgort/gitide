use super::{HeadState, InProgressOperation};
use serde::{Deserialize, Serialize};

/// The state of the working tree, as one snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub head: HeadState,
    /// Upstream ref of the current branch, when it has one.
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub stash_count: u32,
    pub entries: Vec<StatusEntry>,
    pub operation: Option<InProgressOperation>,
}

impl RepoStatus {
    pub fn is_clean(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn has_conflicts(&self) -> bool {
        self.entries.iter().any(|e| e.conflict.is_some())
    }
}

/// One path that differs from HEAD, the index, or both.
///
/// A file can be staged and modified again at the same time, which is why the
/// index and worktree sides are tracked separately rather than collapsed into
/// a single status.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    pub path: String,
    /// Source path of a rename or copy.
    pub orig_path: Option<String>,
    pub index_status: FileStatus,
    pub worktree_status: FileStatus,
    pub conflict: Option<super::ConflictKind>,
    pub is_submodule: bool,
    /// Similarity score of a rename or copy, 0-100.
    pub rename_score: Option<u8>,
}

impl StatusEntry {
    pub fn is_staged(&self) -> bool {
        !matches!(
            self.index_status,
            FileStatus::Unmodified | FileStatus::Untracked
        )
    }

    pub fn is_unstaged(&self) -> bool {
        !matches!(self.worktree_status, FileStatus::Unmodified)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FileStatus {
    Unmodified,
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
    Untracked,
    Ignored,
    Unmerged,
}

impl FileStatus {
    /// Map one half of a porcelain v2 `XY` field.
    pub fn from_code(code: u8) -> Self {
        match code {
            b'M' => FileStatus::Modified,
            b'A' => FileStatus::Added,
            b'D' => FileStatus::Deleted,
            b'R' => FileStatus::Renamed,
            b'C' => FileStatus::Copied,
            b'T' => FileStatus::TypeChanged,
            b'U' => FileStatus::Unmerged,
            b'?' => FileStatus::Untracked,
            b'!' => FileStatus::Ignored,
            _ => FileStatus::Unmodified,
        }
    }
}
