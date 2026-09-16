use crate::state::SharedState;
use git_core::ops::conflicts::{ConflictVersions, Resolution};
use git_core::ops::history::{MergeMode, OperationOutcome};
use git_core::ops::stash::{StashOutcome, StashRequest};
use git_core::{ops, Result};
use tauri::State;

#[tauri::command]
pub async fn merge(
    state: State<'_, SharedState>,
    repo_id: String,
    source: String,
    mode: MergeMode,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::merge(&repo, &source, mode).await
}

/// Replay `branch` on top of `onto`. Dragging a branch onto another in the
/// graph means exactly this, which is why the arguments read that way round.
#[tauri::command]
pub async fn rebase(
    state: State<'_, SharedState>,
    repo_id: String,
    branch: Option<String>,
    onto: String,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::rebase(&repo, branch.as_deref(), &onto).await
}

#[tauri::command]
pub async fn cherry_pick(
    state: State<'_, SharedState>,
    repo_id: String,
    oids: Vec<String>,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::cherry_pick(&repo, &oids).await
}

#[tauri::command]
pub async fn revert(
    state: State<'_, SharedState>,
    repo_id: String,
    oids: Vec<String>,
    mainline: Option<u32>,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::revert(&repo, &oids, mainline).await
}

#[tauri::command]
pub async fn continue_operation(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::continue_operation(&repo).await
}

#[tauri::command]
pub async fn abort_operation(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::abort_operation(&repo).await
}

#[tauri::command]
pub async fn skip_operation(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<OperationOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::history::skip_operation(&repo).await
}

#[tauri::command]
pub async fn stash_push(
    state: State<'_, SharedState>,
    repo_id: String,
    message: Option<String>,
    include_untracked: bool,
    keep_index: bool,
    paths: Option<Vec<String>>,
) -> Result<StashOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let paths = paths.unwrap_or_default();
    ops::stash::push(
        &repo,
        StashRequest {
            message: message.as_deref(),
            include_untracked,
            keep_index,
            paths: &paths,
        },
    )
    .await
}

#[tauri::command]
pub async fn stash_apply(
    state: State<'_, SharedState>,
    repo_id: String,
    oid: String,
    pop: bool,
) -> Result<StashOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::stash::apply(&repo, &oid, pop).await
}

#[tauri::command]
pub async fn stash_drop(state: State<'_, SharedState>, repo_id: String, oid: String) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let _guard = repo.write_lock().await;
    ops::stash::drop_stash(&repo, &oid).await
}

/// The three sides of a conflict plus the working copy, with the labels
/// resolved: "ours" and "theirs" swap meaning during a rebase.
#[tauri::command]
pub async fn get_conflict_versions(
    state: State<'_, SharedState>,
    repo_id: String,
    path: String,
) -> Result<ConflictVersions> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::conflicts::versions(&repo, &path).await
}

#[tauri::command]
pub async fn resolve_conflict(
    state: State<'_, SharedState>,
    repo_id: String,
    path: String,
    resolution: Resolution,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::conflicts::resolve(&repo, &path, &resolution).await
}

#[tauri::command]
pub async fn resolve_all_conflicts(
    state: State<'_, SharedState>,
    repo_id: String,
    resolution: Resolution,
) -> Result<Vec<String>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::conflicts::resolve_all(&repo, &resolution).await
}
