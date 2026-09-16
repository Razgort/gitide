use crate::state::SharedState;
use git_core::model::RepoStatus;
use git_core::Result;
use tauri::State;

/// Snapshot of the working tree, including any operation waiting on the user.
#[tauri::command]
pub async fn get_status(state: State<'_, SharedState>, repo_id: String) -> Result<RepoStatus> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    repo.status().await
}
