//! Repository operations, one module per feature area.

pub mod graph;
pub mod refs;
pub mod state;
pub mod status;

pub use graph::{commit_detail, commit_files, log_page, total_commits};
pub use refs::{list_refs, list_remotes, list_stashes};
pub use state::detect_operation;
pub use status::{head_state, status};
