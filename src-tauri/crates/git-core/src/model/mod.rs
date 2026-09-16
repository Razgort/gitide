//! Types crossing the IPC boundary.
//!
//! Everything here serializes to camelCase so the TypeScript side reads
//! naturally. Object ids are plain hex strings, timestamps are Unix seconds,
//! and paths are repository-relative with forward slashes, exactly as git
//! prints them.

pub mod commit;
pub mod diff;
pub mod ops;
pub mod refs;
pub mod repo;
pub mod status;

pub use commit::{
    ChangeStatus, ChangedFile, Commit, CommitDetail, LogPage, RefDecoration, RefKind,
};
pub use diff::{DiffChange, DiffLine, DiffOptions, DiffTarget, FileDiff, Hunk, LineKind};
pub use ops::{ConflictKind, ConflictedFile, InProgressOperation};
pub use refs::{Ref, Remote, StashEntry, Upstream};
pub use repo::{ChangeKind, HeadState, RepoChanged, RepoInfo, Signature};
pub use status::{FileStatus, RepoStatus, StatusEntry};
