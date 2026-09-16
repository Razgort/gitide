//! Repository operations, one module per feature area.

pub mod diff;
pub mod graph;
pub mod refs;
pub mod staging;
pub mod state;
pub mod status;

pub use diff::{diff, file_at};
pub use graph::{commit_detail, commit_files, log_page, total_commits};
pub use refs::{list_refs, list_remotes, list_stashes};
pub use staging::{commit, discard_files, stage_all, stage_files, unstage_all, unstage_files};
pub use state::detect_operation;
pub use status::{head_state, status};
