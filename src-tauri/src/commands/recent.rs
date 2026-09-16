//! The recent-repositories list, persisted next to the app's own data.

use git_core::{GitError, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const FILE: &str = "recent-repos.json";
const MAX: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    /// Unix seconds of the last open, newest first in the list.
    pub last_opened: i64,
}

#[tauri::command]
pub async fn list_recent_repos(app: AppHandle) -> Result<Vec<RecentRepo>> {
    let mut all = read(&app).await?;
    // A repository can be moved or deleted between sessions; showing a dead
    // entry that fails on click is worse than dropping it.
    all.retain(|r| PathBuf::from(&r.path).exists());
    Ok(all)
}

#[tauri::command]
pub async fn add_recent_repo(app: AppHandle, path: String, name: String) -> Result<Vec<RecentRepo>> {
    let mut all = read(&app).await?;
    all.retain(|r| r.path != path);
    all.insert(
        0,
        RecentRepo {
            path,
            name,
            last_opened: now(),
        },
    );
    all.truncate(MAX);
    write(&app, &all).await?;
    Ok(all)
}

#[tauri::command]
pub async fn remove_recent_repo(app: AppHandle, path: String) -> Result<Vec<RecentRepo>> {
    let mut all = read(&app).await?;
    all.retain(|r| r.path != path);
    write(&app, &all).await?;
    Ok(all)
}

async fn store_path(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| GitError::io(format!("no app data directory: {e}")))?;
    tokio::fs::create_dir_all(&dir).await?;
    Ok(dir.join(FILE))
}

async fn read(app: &AppHandle) -> Result<Vec<RecentRepo>> {
    let path = store_path(app).await?;
    match tokio::fs::read(&path).await {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        // A missing file is the normal first-run state, not an error.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(GitError::io(e)),
    }
}

async fn write(app: &AppHandle, all: &[RecentRepo]) -> Result<()> {
    let path = store_path(app).await?;
    let bytes = serde_json::to_vec_pretty(all)
        .map_err(|e| GitError::io(format!("could not serialize recent repos: {e}")))?;
    tokio::fs::write(&path, bytes).await?;
    Ok(())
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}
