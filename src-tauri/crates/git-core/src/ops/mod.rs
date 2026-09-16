//! Repository operations, one module per feature area.

pub mod branches;
pub mod conflicts;
pub mod diff;
pub mod graph;
pub mod history;
pub mod patch;
pub mod refs;
pub mod remotes;
pub mod staging;
pub mod stash;
pub mod state;
pub mod status;
pub mod sync;

pub use branches::{checkout, create_branch, delete_branch, rename_branch, reset, set_upstream};
pub use conflicts::{resolve, versions};
pub use diff::{diff, file_at, worktree_file};
pub use graph::{commit_detail, commit_files, log_page, total_commits};
pub use history::{abort_operation, cherry_pick, continue_operation, merge, rebase, revert};
pub use patch::{discard_lines, stage_lines, unstage_lines};
pub use refs::{list_refs, list_remotes, list_stashes};
pub use staging::{commit, discard_files, stage_all, stage_files, unstage_all, unstage_files};
pub use state::detect_operation;
pub use status::{head_state, status};
pub use sync::{fetch, pull, push};
