//! Filesystem watching, debounced into one `repo://changed` event per burst.
//!
//! `notify` fires per-file events, and a single `git checkout` can produce
//! thousands. The classifier in `git_core::watch` drops the noise, and this
//! module collapses whatever is left into at most one event per second.

use git_core::model::RepoChanged;
use git_core::watch::{classify, watch_roots, ChangeBatch, DEBOUNCE, MAX_RATE};
use git_core::Repository;
use notify::{RecursiveMode, Watcher};
use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

pub const EVENT_REPO_CHANGED: &str = "repo://changed";

pub struct WatcherHandle {
    cancel: CancellationToken,
}

impl WatcherHandle {
    pub fn stop(&self) {
        self.cancel.cancel();
    }
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

/// Start watching `repo`, emitting `repo://changed` to the frontend.
pub fn spawn(app: AppHandle, repo: &Repository) -> WatcherHandle {
    let cancel = CancellationToken::new();
    let repo_id = repo.id().to_string();
    let git_dir = repo.git_dir().to_path_buf();
    let common_dir = repo.common_dir().to_path_buf();
    let roots = watch_roots(repo.worktree(), &git_dir, &common_dir);

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();

    // The notify watcher runs on its own thread and must stay alive for as
    // long as we watch, so it is moved into the task below.
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let _ = tx.send(event.paths);
        }
    });

    let mut watcher = match watcher {
        Ok(w) => w,
        Err(err) => {
            tracing::warn!(%err, "could not create a filesystem watcher");
            return WatcherHandle { cancel };
        }
    };

    for root in &roots {
        if let Err(err) = watcher.watch(root, RecursiveMode::Recursive) {
            tracing::warn!(path = %root.display(), %err, "could not watch path");
        }
    }

    let task_cancel = cancel.clone();
    tauri::async_runtime::spawn(async move {
        // Keeping the watcher owned here ties its lifetime to this task.
        let _watcher = watcher;
        let mut batch = ChangeBatch::default();
        let mut last_emit = Instant::now() - MAX_RATE;
        let mut deadline: Option<Instant> = None;

        loop {
            let sleep_for = deadline
                .map(|d| d.saturating_duration_since(Instant::now()))
                .unwrap_or(std::time::Duration::from_secs(3600));

            tokio::select! {
                _ = task_cancel.cancelled() => break,
                paths = rx.recv() => {
                    let Some(paths) = paths else { break };
                    for path in paths {
                        if let Some(kind) = classify(&path, &git_dir, &common_dir) {
                            batch.add(kind);
                        }
                    }
                    if !batch.is_empty() {
                        deadline = Some(Instant::now() + DEBOUNCE);
                    }
                }
                _ = tokio::time::sleep(sleep_for) => {
                    deadline = None;
                    if batch.is_empty() {
                        continue;
                    }
                    // Under continuous churn, hold the burst open rather than
                    // emitting faster than the UI can refresh.
                    if last_emit.elapsed() < MAX_RATE {
                        deadline = Some(last_emit + MAX_RATE);
                        continue;
                    }
                    let kinds = batch.take();
                    last_emit = Instant::now();
                    let payload = RepoChanged { repo_id: repo_id.clone(), kinds };
                    if let Err(err) = app.emit(EVENT_REPO_CHANGED, &payload) {
                        tracing::warn!(%err, "could not emit repo://changed");
                    }
                }
            }
        }
        tracing::debug!(repo = %repo_id, "watcher stopped");
    });

    WatcherHandle { cancel }
}
