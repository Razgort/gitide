use crate::state::SharedState;
use git_core::model::{DiffOptions, DiffTarget, FileDiff};
use git_core::ops::staging::CommitRequest;
use git_core::{ops, Result};
use tauri::State;

#[tauri::command]
pub async fn get_diff(
    state: State<'_, SharedState>,
    repo_id: String,
    target: DiffTarget,
    options: Option<DiffOptions>,
) -> Result<FileDiff> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::diff::diff(&repo, &target, &options.unwrap_or_default()).await
}

/// Whole file content at a revision, for the side-by-side view.
#[tauri::command]
pub async fn get_file_at(
    state: State<'_, SharedState>,
    repo_id: String,
    revision: String,
    path: String,
) -> Result<String> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::diff::file_at(&repo, &revision, &path).await
}

/// Stage only the ticked lines of a file.
///
/// `target` and `options` are the ones the diff on screen was read with: the
/// line ids only mean anything against that exact diff.
/// The working copy of a file, which no revision can name.
#[tauri::command]
pub async fn get_worktree_file(
    state: State<'_, SharedState>,
    repo_id: String,
    path: String,
) -> Result<String> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::diff::worktree_file(&repo, &path).await
}

#[tauri::command]
pub async fn stage_lines(
    state: State<'_, SharedState>,
    repo_id: String,
    target: DiffTarget,
    options: Option<DiffOptions>,
    lines: Vec<u32>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::patch::stage_lines(&repo, &target, &options.unwrap_or_default(), &lines).await
}

#[tauri::command]
pub async fn unstage_lines(
    state: State<'_, SharedState>,
    repo_id: String,
    target: DiffTarget,
    options: Option<DiffOptions>,
    lines: Vec<u32>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::patch::unstage_lines(&repo, &target, &options.unwrap_or_default(), &lines).await
}

#[tauri::command]
pub async fn discard_lines(
    state: State<'_, SharedState>,
    repo_id: String,
    target: DiffTarget,
    options: Option<DiffOptions>,
    lines: Vec<u32>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::patch::discard_lines(&repo, &target, &options.unwrap_or_default(), &lines).await
}

#[tauri::command]
pub async fn stage_files(
    state: State<'_, SharedState>,
    repo_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::stage_files(&repo, &paths).await
}

#[tauri::command]
pub async fn unstage_files(
    state: State<'_, SharedState>,
    repo_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::unstage_files(&repo, &paths).await
}

#[tauri::command]
pub async fn stage_all(state: State<'_, SharedState>, repo_id: String) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::stage_all(&repo).await
}

#[tauri::command]
pub async fn unstage_all(state: State<'_, SharedState>, repo_id: String) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::unstage_all(&repo).await
}

/// Throw away worktree changes. `untracked` paths are deleted from disk, so
/// the caller is expected to have confirmed with the user first.
#[tauri::command]
pub async fn discard_files(
    state: State<'_, SharedState>,
    repo_id: String,
    paths: Vec<String>,
    untracked: Vec<String>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::discard_files(&repo, &paths, &untracked).await
}

#[tauri::command]
pub async fn commit(
    state: State<'_, SharedState>,
    repo_id: String,
    message: String,
    amend: bool,
    no_verify: bool,
) -> Result<String> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::commit(
        &repo,
        CommitRequest {
            message: &message,
            amend,
            no_verify,
        },
    )
    .await
}

#[tauri::command]
pub async fn get_commit_template(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<Option<String>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::commit_template(&repo).await
}

/// The message of HEAD, for prefilling an amend.
#[tauri::command]
pub async fn get_head_message(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<Option<String>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::staging::head_message(&repo).await
}
