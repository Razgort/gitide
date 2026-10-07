use crate::state::SharedState;
use git_core::ops::sync::{NetworkOptions, PullMode, PushRequest, SyncOutcome};
use git_core::{ops, ProgressSink, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub const EVENT_PROGRESS: &str = "git://progress";
pub const EVENT_OPERATION: &str = "git://operation";

/// One progress tick of a network operation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub operation_id: String,
    pub repo_id: String,
    pub phase: String,
    pub percent: Option<u8>,
    pub current: Option<u64>,
    pub total: Option<u64>,
    /// Weighted progress across all phases, for a bar that only moves forward.
    pub overall: Option<u8>,
    pub message: Option<String>,
}

/// The lifecycle of a long operation, so the UI can show and clear a spinner
/// without guessing.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationEvent {
    pub operation_id: String,
    pub repo_id: String,
    pub kind: String,
    pub state: &'static str,
    pub detail: Option<String>,
}

/// Build a sink that forwards git's progress to the frontend.
fn progress_sink(app: &AppHandle, operation_id: &str, repo_id: &str) -> ProgressSink {
    let app = app.clone();
    let operation_id = operation_id.to_string();
    let repo_id = repo_id.to_string();
    ProgressSink::new(move |update| {
        let payload = ProgressEvent {
            operation_id: operation_id.clone(),
            repo_id: repo_id.clone(),
            phase: update.phase,
            percent: update.percent,
            current: update.current,
            total: update.total,
            overall: update.overall,
            message: update.message,
        };
        let _ = app.emit(EVENT_PROGRESS, payload);
    })
}

fn emit_state(app: &AppHandle, operation_id: &str, repo_id: &str, kind: &str, state: &'static str, detail: Option<String>) {
    let _ = app.emit(
        EVENT_OPERATION,
        OperationEvent {
            operation_id: operation_id.to_string(),
            repo_id: repo_id.to_string(),
            kind: kind.to_string(),
            state,
            detail,
        },
    );
}

#[tauri::command]
pub async fn fetch(
    app: AppHandle,
    state: State<'_, SharedState>,
    repo_id: String,
    operation_id: String,
    remote: Option<String>,
    prune: bool,
) -> Result<SyncOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let cancel = state.begin_operation(operation_id.clone()).await;
    emit_state(&app, &operation_id, &repo_id, "fetch", "started", None);

    let outcome = ops::sync::fetch(
        &repo,
        NetworkOptions {
            remote: remote.as_deref(),
            progress: Some(progress_sink(&app, &operation_id, &repo_id)),
            cancel: Some(cancel),
        },
        prune,
    )
    .await;

    state.end_operation(&operation_id).await;
    finish(&app, &operation_id, &repo_id, "fetch", &outcome);

    // Keeping the commit-graph current is what stops --topo-order from
    // crawling on a big repository; a failure only costs speed.
    if outcome.is_ok() {
        let repo = repo.clone();
        tauri::async_runtime::spawn(async move {
            let _ = ops::graph::write_commit_graph(&repo).await;
        });
    }
    outcome
}

#[tauri::command]
pub async fn pull(
    app: AppHandle,
    state: State<'_, SharedState>,
    repo_id: String,
    operation_id: String,
    remote: Option<String>,
    mode: PullMode,
    autostash: Option<bool>,
) -> Result<SyncOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let cancel = state.begin_operation(operation_id.clone()).await;
    emit_state(&app, &operation_id, &repo_id, "pull", "started", None);

    let outcome = ops::sync::pull(
        &repo,
        NetworkOptions {
            remote: remote.as_deref(),
            progress: Some(progress_sink(&app, &operation_id, &repo_id)),
            cancel: Some(cancel),
        },
        mode,
        autostash.unwrap_or(false),
    )
    .await;

    state.end_operation(&operation_id).await;
    finish(&app, &operation_id, &repo_id, "pull", &outcome);
    outcome
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn push(
    app: AppHandle,
    state: State<'_, SharedState>,
    repo_id: String,
    operation_id: String,
    remote: String,
    source: String,
    destination: Option<String>,
    set_upstream: bool,
    force_with_lease: bool,
    delete: bool,
) -> Result<SyncOutcome> {
    let repo = super::repo::require_repo(&state, &repo_id).await?;
    let cancel = state.begin_operation(operation_id.clone()).await;
    emit_state(&app, &operation_id, &repo_id, "push", "started", None);

    let outcome = ops::sync::push(
        &repo,
        PushRequest {
            remote: &remote,
            source: &source,
            destination: destination.as_deref(),
            set_upstream,
            force_with_lease,
            delete,
        },
        NetworkOptions {
            remote: Some(&remote),
            progress: Some(progress_sink(&app, &operation_id, &repo_id)),
            cancel: Some(cancel),
        },
    )
    .await;

    state.end_operation(&operation_id).await;
    finish(&app, &operation_id, &repo_id, "push", &outcome);
    outcome
}

/// Stop a running network operation. Returns false when it already finished.
#[tauri::command]
pub async fn cancel_operation(state: State<'_, SharedState>, operation_id: String) -> Result<bool> {
    Ok(state.cancel_operation(&operation_id).await)
}

fn finish(
    app: &AppHandle,
    operation_id: &str,
    repo_id: &str,
    kind: &str,
    outcome: &Result<SyncOutcome>,
) {
    match outcome {
        Ok(_) => emit_state(app, operation_id, repo_id, kind, "finished", None),
        Err(error) => emit_state(
            app,
            operation_id,
            repo_id,
            kind,
            if matches!(error, git_core::GitError::Cancelled) {
                "cancelled"
            } else {
                "failed"
            },
            Some(error.to_string()),
        ),
    }
}
