use serde::{Deserialize, Serialize};

/// A multi-step git operation that stopped and is waiting on the user.
///
/// `oursLabel` and `theirsLabel` exist because the meaning of "ours" flips
/// during a rebase: ours is the branch being replayed onto, theirs is the
/// commit being replayed. Showing raw ours/theirs there misleads everyone, so
/// the labels are resolved once, here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum InProgressOperation {
    Merge {
        theirs: Vec<String>,
        message: Option<String>,
        conflicted: Vec<ConflictedFile>,
        ours_label: String,
        theirs_label: String,
    },
    Rebase {
        head_name: Option<String>,
        onto: String,
        current: u32,
        total: u32,
        interactive: bool,
        stopped_oid: Option<String>,
        conflicted: Vec<ConflictedFile>,
        ours_label: String,
        theirs_label: String,
    },
    CherryPick {
        oid: String,
        conflicted: Vec<ConflictedFile>,
        ours_label: String,
        theirs_label: String,
    },
    Revert {
        oid: String,
        conflicted: Vec<ConflictedFile>,
        ours_label: String,
        theirs_label: String,
    },
    Bisect,
}

impl InProgressOperation {
    pub fn conflicted(&self) -> &[ConflictedFile] {
        match self {
            InProgressOperation::Merge { conflicted, .. }
            | InProgressOperation::Rebase { conflicted, .. }
            | InProgressOperation::CherryPick { conflicted, .. }
            | InProgressOperation::Revert { conflicted, .. } => conflicted,
            InProgressOperation::Bisect => &[],
        }
    }

    /// Short name used in messages and as the `kind` the frontend switches on.
    pub fn label(&self) -> &'static str {
        match self {
            InProgressOperation::Merge { .. } => "merge",
            InProgressOperation::Rebase { .. } => "rebase",
            InProgressOperation::CherryPick { .. } => "cherry-pick",
            InProgressOperation::Revert { .. } => "revert",
            InProgressOperation::Bisect => "bisect",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictedFile {
    pub path: String,
    pub kind: ConflictKind,
    /// Blob ids of the three merge stages; a missing stage means the side
    /// added or deleted the file.
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictKind {
    BothModified,
    BothAdded,
    BothDeleted,
    AddedByUs,
    AddedByThem,
    DeletedByUs,
    DeletedByThem,
}

impl ConflictKind {
    /// Decode a porcelain v2 unmerged `XY` pair.
    pub fn from_xy(x: u8, y: u8) -> Option<Self> {
        match (x, y) {
            (b'D', b'D') => Some(ConflictKind::BothDeleted),
            (b'A', b'U') => Some(ConflictKind::AddedByUs),
            (b'U', b'D') => Some(ConflictKind::DeletedByThem),
            (b'U', b'A') => Some(ConflictKind::AddedByThem),
            (b'D', b'U') => Some(ConflictKind::DeletedByUs),
            (b'A', b'A') => Some(ConflictKind::BothAdded),
            (b'U', b'U') => Some(ConflictKind::BothModified),
            _ => None,
        }
    }

    /// True when the conflict is about the file existing at all, so there is
    /// no text to merge and the UI must offer keep/delete instead.
    pub fn is_existence_conflict(self) -> bool {
        !matches!(self, ConflictKind::BothModified | ConflictKind::BothAdded)
    }
}
