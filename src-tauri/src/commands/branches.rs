use crate::state::SharedState;
use git_core::ops::branches::{CheckoutResult, CheckoutTarget, ResetMode};
use git_core::{ops, Result};
use tauri::State;

#[tauri::command]
pub async fn checkout(
    state: State<'_, SharedState>,
    repo_id: String,
    target: CheckoutTarget,
    stash_dirty: bool,
) -> Result<CheckoutResult> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::checkout(&repo, &target, stash_dirty).await
}

#[tauri::command]
pub async fn create_branch(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
    start_point: Option<String>,
    checkout: bool,
) -> Result<()> {
    // Validated before running anything, so an obviously bad name fails with
    // a typed error rather than raw git output.
    ops::branches::validate_branch_name(&name)?;
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::create_branch(&repo, &name, start_point.as_deref(), checkout).await
}

#[tauri::command]
pub async fn delete_branch(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
    force: bool,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::delete_branch(&repo, &name, force).await
}

#[tauri::command]
pub async fn rename_branch(
    state: State<'_, SharedState>,
    repo_id: String,
    old: String,
    new: String,
) -> Result<()> {
    ops::branches::validate_branch_name(&new)?;
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::rename_branch(&repo, &old, &new).await
}

#[tauri::command]
pub async fn set_upstream(
    state: State<'_, SharedState>,
    repo_id: String,
    branch: String,
    upstream: Option<String>,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::set_upstream(&repo, &branch, upstream.as_deref()).await
}

#[tauri::command]
pub async fn create_tag(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
    oid: Option<String>,
    message: Option<String>,
) -> Result<()> {
    ops::branches::validate_branch_name(&name)?;
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::create_tag(&repo, &name, oid.as_deref(), message.as_deref()).await
}

#[tauri::command]
pub async fn delete_tag(state: State<'_, SharedState>, repo_id: String, name: String) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::delete_tag(&repo, &name).await
}

/// Move the current branch to another commit. `hard` destroys uncommitted
/// work, which is why the UI confirms it separately.
#[tauri::command]
pub async fn reset(
    state: State<'_, SharedState>,
    repo_id: String,
    target: String,
    mode: ResetMode,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::branches::reset(&repo, &target, mode).await
}

#[tauri::command]
pub async fn add_remote(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
    url: String,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::remotes::add(&repo, &name, &url).await
}

#[tauri::command]
pub async fn remove_remote(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::remotes::remove(&repo, &name).await
}

#[tauri::command]
pub async fn rename_remote(
    state: State<'_, SharedState>,
    repo_id: String,
    old: String,
    new: String,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::remotes::rename(&repo, &old, &new).await
}

#[tauri::command]
pub async fn set_remote_url(
    state: State<'_, SharedState>,
    repo_id: String,
    name: String,
    url: String,
    push: bool,
) -> Result<()> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    ops::remotes::set_url(&repo, &name, &url, push).await
}
