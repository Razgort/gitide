//! GitIDE: a visual client for everyday Git.
//!
//! This crate is the Tauri shell. All git knowledge lives in `git-core`, which
//! has no dependency on Tauri and is unit-tested on its own.

mod commands;
mod state;
mod watcher;

use state::{AppState, SharedState};
use std::sync::Arc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_tracing();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(Arc::new(AppState::new()) as SharedState)
        // `generate_handler!` expands the command's own module path, so these
        // cannot be shortened to re-exports.
        .invoke_handler(tauri::generate_handler![
            commands::repo::check_git,
            commands::repo::set_git_path,
            commands::repo::open_repo,
            commands::repo::close_repo,
            commands::repo::get_repo_info,
            commands::status::get_status,
            commands::graph::get_log_page,
            commands::graph::get_commit,
            commands::graph::get_commit_files,
            commands::graph::list_refs,
            commands::graph::list_remotes,
            commands::graph::list_stashes,
            commands::staging::get_diff,
            commands::staging::get_file_at,
            commands::staging::get_worktree_file,
            commands::staging::stage_lines,
            commands::staging::unstage_lines,
            commands::staging::discard_lines,
            commands::staging::stage_files,
            commands::staging::unstage_files,
            commands::staging::stage_all,
            commands::staging::unstage_all,
            commands::staging::discard_files,
            commands::staging::commit,
            commands::staging::get_commit_template,
            commands::staging::get_head_message,
            commands::branches::checkout,
            commands::branches::create_branch,
            commands::branches::delete_branch,
            commands::branches::rename_branch,
            commands::branches::set_upstream,
            commands::branches::create_tag,
            commands::branches::delete_tag,
            commands::branches::reset,
            commands::branches::add_remote,
            commands::branches::remove_remote,
            commands::branches::rename_remote,
            commands::branches::set_remote_url,
            commands::sync::fetch,
            commands::sync::pull,
            commands::sync::push,
            commands::sync::cancel_operation,
            commands::history::merge,
            commands::history::rebase,
            commands::history::cherry_pick,
            commands::history::revert,
            commands::history::continue_operation,
            commands::history::abort_operation,
            commands::history::skip_operation,
            commands::history::stash_push,
            commands::history::stash_apply,
            commands::history::stash_drop,
            commands::history::get_conflict_versions,
            commands::history::resolve_conflict,
            commands::history::resolve_all_conflicts,
            commands::recent::list_recent_repos,
            commands::recent::add_recent_repo,
            commands::recent::remove_recent_repo,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitIDE");
}

fn init_tracing() {
    use tracing_subscriber::{fmt, EnvFilter};
    let filter = EnvFilter::try_from_env("GITIDE_LOG")
        .unwrap_or_else(|_| EnvFilter::new("gitide=debug,git_core=debug,warn"));
    let _ = fmt().with_env_filter(filter).with_target(true).try_init();
}
