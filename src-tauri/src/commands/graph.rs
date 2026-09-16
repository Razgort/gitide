use crate::state::SharedState;
use git_core::model::{ChangedFile, CommitDetail, LogPage, Ref, Remote, StashEntry};
use git_core::{ops, Result};
use tauri::State;

/// One page of the commit log.
///
/// `refs` narrows the walk to those starting points, which is how the branch
/// selector works; an empty list means every ref.
///
/// `generation` is the token from a previous page. Passing it back lets the
/// backend detect that history moved, or that the selection changed, and tell
/// the UI to reload from the top rather than stitching two inconsistent pages
/// together.
#[tauri::command]
pub async fn get_log_page(
    state: State<'_, SharedState>,
    repo_id: String,
    offset: u32,
    limit: u32,
    generation: Option<String>,
    refs: Option<Vec<String>>,
) -> Result<LogPage> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let refs = refs.unwrap_or_default();
    ops::graph::log_page(&repo, offset, limit, generation.as_deref(), &refs).await
}

#[tauri::command]
pub async fn get_commit(
    state: State<'_, SharedState>,
    repo_id: String,
    oid: String,
    parent: Option<String>,
) -> Result<CommitDetail> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::graph::commit_detail(&repo, &oid, parent.as_deref()).await
}

#[tauri::command]
pub async fn get_commit_files(
    state: State<'_, SharedState>,
    repo_id: String,
    oid: String,
    parent: Option<String>,
) -> Result<Vec<ChangedFile>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::graph::commit_files(&repo, &oid, parent.as_deref()).await
}

#[tauri::command]
pub async fn list_refs(state: State<'_, SharedState>, repo_id: String) -> Result<Vec<Ref>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::refs::list_refs(&repo).await
}

#[tauri::command]
pub async fn list_remotes(state: State<'_, SharedState>, repo_id: String) -> Result<Vec<Remote>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::refs::list_remotes(&repo).await
}

#[tauri::command]
pub async fn list_stashes(
    state: State<'_, SharedState>,
    repo_id: String,
) -> Result<Vec<StashEntry>> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::refs::list_stashes(&repo).await
}
