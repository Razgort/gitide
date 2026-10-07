//! Error taxonomy shared across the IPC boundary.
//!
//! Every variant is serialized with an internal `kind` tag so the frontend can
//! `switch` on it without string matching on messages.

use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum GitError {
    #[error("git executable not found (searched: {searched:?})")]
    GitNotFound { searched: Vec<String> },

    #[error("git {found} is too old, {required} or newer is required")]
    GitTooOld { found: String, required: String },

    #[error("{path} is not a git repository")]
    NotARepository { path: String },

    #[error("repository {id} is not open")]
    RepoNotOpen { id: String },

    #[error("git {command} failed with exit code {exit_code:?}: {stderr}")]
    CommandFailed {
        command: String,
        exit_code: Option<i32>,
        stderr: String,
    },

    #[error("operation was cancelled")]
    Cancelled,

    #[error("git {command} timed out after {seconds}s")]
    Timeout { command: String, seconds: u64 },

    #[error("failed to parse git output ({context}): {detail}")]
    Parse { context: String, detail: String },

    #[error("i/o error: {detail}")]
    Io { detail: String },

    #[error("authentication failed for {remote}")]
    AuthFailed { remote: String },

    #[error("network error: {detail}")]
    Network { detail: String },

    #[error("the repository index is locked by another process")]
    IndexLocked,

    #[error("the operation left {} file(s) conflicted", files.len())]
    Conflicts { files: Vec<String> },

    #[error("the working tree has changes in the way")]
    LocalChangesInTheWay,

    #[error("local changes to {} file(s) would be overwritten", files.len())]
    WouldOverwrite { files: Vec<String> },

    #[error("branch {branch} is not fully merged")]
    NotFullyMerged { branch: String },

    #[error("push was rejected: {reason}")]
    PushRejected { reason: String },

    #[error("nothing to commit")]
    NothingToCommit,

    #[error("a {operation} is already in progress")]
    OperationInProgress { operation: String },

    #[error("path {path} cannot be represented in a patch")]
    UnsupportedPath { path: String },

    #[error("{path} is too large ({bytes} bytes)")]
    FileTooLarge { path: String, bytes: u64 },

    #[error("{path} is locked by another program")]
    FileLocked { path: String },

    #[error("branch {name} already exists")]
    BranchExists { name: String },

    #[error("{name} is not a valid ref name")]
    InvalidRefName { name: String },

    #[error("the patch no longer applies, the file changed on disk")]
    PatchDoesNotApply,
}

impl GitError {
    pub fn io(err: impl std::fmt::Display) -> Self {
        GitError::Io {
            detail: err.to_string(),
        }
    }

    pub fn parse(context: impl Into<String>, detail: impl std::fmt::Display) -> Self {
        GitError::Parse {
            context: context.into(),
            detail: detail.to_string(),
        }
    }

    pub fn not_a_repository(path: &std::path::Path) -> Self {
        GitError::NotARepository {
            path: path.display().to_string(),
        }
    }
}

impl From<std::io::Error> for GitError {
    fn from(err: std::io::Error) -> Self {
        GitError::io(err)
    }
}

pub type Result<T> = std::result::Result<T, GitError>;

/// Best-effort classification of a failing git invocation from its stderr.
///
/// Ordering matters: the more specific patterns are tested first, because git
/// often prints several of these hints in one message.
pub fn classify(command: &str, exit_code: Option<i32>, stderr: &str) -> GitError {
    let low = stderr.to_ascii_lowercase();
    let has = |needle: &str| low.contains(needle);

    if has("terminal prompts disabled")
        || has("could not read username")
        || has("could not read password")
        || has("authentication failed")
        || has("permission denied (publickey)")
        || has("http basic: access denied")
    {
        return GitError::AuthFailed {
            remote: extract_remote(stderr).unwrap_or_else(|| "remote".into()),
        };
    }
    if has("could not resolve host")
        || has("connection timed out")
        || has("failed to connect")
        || has("unable to access")
        || has("connection refused")
    {
        return GitError::Network {
            detail: first_meaningful_line(stderr),
        };
    }
    if has("index.lock") && has("file exists") {
        return GitError::IndexLocked;
    }
    // A rebase refuses to start on a dirty tree, and a pull that rebases
    // inherits that. Worth its own kind: the caller can offer to stash.
    if has("cannot pull with rebase")
        || has("cannot rebase: you have unstaged changes")
        || has("cannot rebase: your index contains uncommitted changes")
        || (has("please commit or stash them") && !has("would be overwritten by"))
    {
        return GitError::LocalChangesInTheWay;
    }
    if has("would be overwritten by") {
        return GitError::WouldOverwrite {
            files: indented_file_list(stderr),
        };
    }
    if has("is not fully merged") {
        return GitError::NotFullyMerged {
            branch: extract_quoted(stderr).unwrap_or_default(),
        };
    }
    if has("[rejected]") || has("non-fast-forward") || has("stale info") || has("fetch first") {
        return GitError::PushRejected {
            reason: first_meaningful_line(stderr),
        };
    }
    if has("nothing to commit") || has("no changes added to commit") {
        return GitError::NothingToCommit;
    }
    if has("already exists") && command.contains("branch") {
        return GitError::BranchExists {
            name: extract_quoted(stderr).unwrap_or_default(),
        };
    }
    if has("is not a valid branch name") || has("not a valid ref") {
        return GitError::InvalidRefName {
            name: extract_quoted(stderr).unwrap_or_default(),
        };
    }
    if has("patch does not apply") || has("does not match index") {
        return GitError::PatchDoesNotApply;
    }
    if has("unable to unlink") || has("permission denied") {
        return GitError::FileLocked {
            path: extract_quoted(stderr).unwrap_or_default(),
        };
    }

    GitError::CommandFailed {
        command: command.to_string(),
        exit_code,
        stderr: truncate(stderr, 4096),
    }
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.trim_end().to_string()
    } else {
        let mut cut = max;
        while cut > 0 && !s.is_char_boundary(cut) {
            cut -= 1;
        }
        format!("{}…", &s[..cut])
    }
}

fn first_meaningful_line(stderr: &str) -> String {
    stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("remote:"))
        .unwrap_or("")
        .to_string()
}

/// Git lists affected paths indented by a tab under a headline sentence.
fn indented_file_list(stderr: &str) -> Vec<String> {
    stderr
        .lines()
        .filter(|l| l.starts_with('\t') || l.starts_with("        "))
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

fn extract_quoted(s: &str) -> Option<String> {
    let start = s.find('\'')?;
    let rest = &s[start + 1..];
    let end = rest.find('\'')?;
    Some(rest[..end].to_string())
}

fn extract_remote(stderr: &str) -> Option<String> {
    stderr
        .lines()
        .find_map(|l| l.strip_prefix("fatal: unable to access '"))
        .and_then(|rest| rest.split('\'').next())
        .map(str::to_string)
}

impl From<PathBuf> for GitError {
    fn from(path: PathBuf) -> Self {
        GitError::not_a_repository(&path)
    }
}
