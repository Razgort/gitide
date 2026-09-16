use serde::{Deserialize, Serialize};

/// What to diff. Each variant maps to a different pair of git revisions.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum DiffTarget {
    /// Worktree against the index: the unstaged changes.
    Worktree {
        path: String,
        orig_path: Option<String>,
    },
    /// Index against HEAD: the staged changes.
    Index {
        path: String,
        orig_path: Option<String>,
    },
    /// A commit against one of its parents, or against nothing for a root.
    Commit {
        oid: String,
        parent: Option<String>,
        path: String,
        orig_path: Option<String>,
    },
    /// A stash against the commit it was taken from.
    Stash { oid: String, path: String },
    /// A file git does not track yet, shown as entirely added.
    Untracked { path: String },
}

impl DiffTarget {
    pub fn path(&self) -> &str {
        match self {
            DiffTarget::Worktree { path, .. }
            | DiffTarget::Index { path, .. }
            | DiffTarget::Commit { path, .. }
            | DiffTarget::Stash { path, .. }
            | DiffTarget::Untracked { path } => path,
        }
    }

    pub fn orig_path(&self) -> Option<&str> {
        match self {
            DiffTarget::Worktree { orig_path, .. }
            | DiffTarget::Index { orig_path, .. }
            | DiffTarget::Commit { orig_path, .. } => orig_path.as_deref(),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    /// Lines of context around each change.
    pub context: u32,
    pub ignore_whitespace: bool,
    /// Load a file that exceeds the size guard anyway.
    pub force_large: bool,
}

impl Default for DiffOptions {
    fn default() -> Self {
        Self {
            context: 3,
            ignore_whitespace: false,
            force_large: false,
        }
    }
}

/// The diff of one file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub orig_path: Option<String>,
    pub change: DiffChange,
    pub old_mode: Option<String>,
    pub new_mode: Option<String>,
    pub is_binary: bool,
    /// True when the file was refused by the size guard; the UI offers to
    /// load it anyway.
    pub too_large: bool,
    pub size_bytes: u64,
    /// True when the content was not valid UTF-8 and had to be replaced
    /// lossily. Line-level staging is disabled for such a file, because the
    /// patch we would build no longer matches the bytes git holds.
    pub text_encoding_lossy: bool,
    pub hunks: Vec<Hunk>,
    pub additions: u32,
    pub deletions: u32,
}

impl FileDiff {
    /// An empty diff, for a file whose content cannot or need not be shown.
    pub fn placeholder(path: String, change: DiffChange) -> Self {
        Self {
            path,
            orig_path: None,
            change,
            old_mode: None,
            new_mode: None,
            is_binary: false,
            too_large: false,
            size_bytes: 0,
            text_encoding_lossy: false,
            hunks: Vec::new(),
            additions: 0,
            deletions: 0,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.hunks.is_empty()
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DiffChange {
    Added,
    Deleted,
    Modified,
    Renamed,
    Copied,
    TypeChanged,
}

/// One contiguous run of changed lines with its surrounding context.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    /// Index of the hunk within the file, and the id the UI stages by.
    pub id: u32,
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    /// The text git prints after the `@@`, usually the enclosing function.
    pub section: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// Stable within a file, so the UI can send back a selection.
    pub id: u32,
    pub kind: LineKind,
    pub text: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    /// The file ends here without a trailing newline.
    pub no_newline_at_eof: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LineKind {
    Context,
    Added,
    Removed,
}

impl LineKind {
    pub fn prefix(self) -> u8 {
        match self {
            LineKind::Context => b' ',
            LineKind::Added => b'+',
            LineKind::Removed => b'-',
        }
    }
}
