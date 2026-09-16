use crate::state::SharedState;
use git_core::model::RepoInfo;
use git_core::{GitError, Repository, Result};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, State};

/// Where the git binary is and whether it is usable.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub path: String,
    pub version: String,
}

#[tauri::command]
pub async fn check_git(state: State<'_, SharedState>) -> Result<GitInfo> {
    let runner = state.runner().await?;
    Ok(GitInfo {
        path: runner.locator().path().display().to_string(),
        version: runner.locator().version().to_string(),
    })
}

/// Override the discovered git, for installs in unusual places.
#[tauri::command]
pub async fn set_git_path(state: State<'_, SharedState>, path: Option<String>) -> Result<GitInfo> {
    state.set_git_override(path.map(PathBuf::from)).await;
    check_git(state).await
}

/// Open the repository containing `path` and start watching it.
///
/// Accepts a subdirectory: git resolves the worktree root, so dropping any
/// folder of a project works.
#[tauri::command]
pub async fn open_repo(
    app: AppHandle,
    state: State<'_, SharedState>,
    path: String,
) -> Result<RepoInfo> {
    let runner = state.runner().await?;
    let repo = Repository::open(runner, &path).await?;
    let info = repo.info().clone();

    let handle = crate::watcher::spawn(app, &repo);
    state.set_watcher(info.id.clone(), handle).await;
    state.insert_repo(repo).await;

    tracing::info!(repo = %info.id, "opened repository");
    Ok(info)
}

#[tauri::command]
pub async fn close_repo(state: State<'_, SharedState>, repo_id: String) -> Result<()> {
    state.remove_repo(&repo_id).await;
    Ok(())
}

/// Re-read the repository identity, which changes when HEAD moves.
#[tauri::command]
pub async fn get_repo_info(state: State<'_, SharedState>, repo_id: String) -> Result<RepoInfo> {
    let repo = state.repo(&repo_id).await?;
    let mut info = repo.info().clone();
    info.head = repo.refresh_head().await?;
    Ok(info)
}

/// Guard used by commands that need a repository to exist on disk still.
pub(crate) async fn require_repo(state: &SharedState, repo_id: &str) -> Result<Repository> {
    let repo = state.repo(repo_id).await?;
    if !repo.worktree().exists() {
        state.remove_repo(repo_id).await;
        return Err(GitError::NotARepository {
            path: repo_id.to_string(),
        });
    }
    Ok(repo)
}
