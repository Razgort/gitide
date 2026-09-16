//! Merge, rebase, cherry-pick, revert, and finishing or abandoning them.
//!
//! These all share one shape: they may stop half-way and wait for the user.
//! Exit code 1 with conflicts is therefore an outcome, not a failure, and is
//! reported as such so the UI can open the conflict resolver instead of a
//! error toast.

use crate::error::Result;
use crate::model::InProgressOperation;
use crate::repo::Repository;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MergeMode {
    /// Fast-forward when possible, otherwise create a merge commit.
    Default,
    /// Always create a merge commit, keeping the branch visible in history.
    NoFf,
    /// Refuse unless it fast-forwards.
    FfOnly,
    /// Apply the changes without recording the merge.
    Squash,
}

/// What an operation did, or where it stopped.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationOutcome {
    pub status: OperationStatus,
    /// Files left conflicted, when it stopped.
    pub conflicted: Vec<String>,
    pub message: String,
    pub operation: Option<InProgressOperation>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum OperationStatus {
    /// Finished cleanly.
    Completed,
    /// Nothing to do.
    AlreadyUpToDate,
    /// Stopped and waiting on the user.
    Conflicted,
    /// Abandoned, leaving the repository as it was.
    Aborted,
}

pub async fn merge(repo: &Repository, source: &str, mode: MergeMode) -> Result<OperationOutcome> {
    let _guard = repo.write_lock().await;

    let mut args: Vec<String> = vec!["merge".into(), "--no-edit".into()];
    match mode {
        MergeMode::Default => {}
        MergeMode::NoFf => args.push("--no-ff".into()),
        MergeMode::FfOnly => args.push("--ff-only".into()),
        MergeMode::Squash => args.push("--squash".into()),
    }
    args.push(source.to_string());

    run_and_classify(repo, args).await
}

/// Replay `branch` on top of `onto`.
///
/// Dragging a branch onto another in the graph means exactly this, which is
/// why the argument order matches: git checks `branch` out first.
pub async fn rebase(repo: &Repository, branch: Option<&str>, onto: &str) -> Result<OperationOutcome> {
    let _guard = repo.write_lock().await;

    let mut args: Vec<String> = vec![
        "rebase".into(),
        // Local changes would otherwise block the rebase outright; stashing
        // them around it is what the user means by "rebase this".
        "--autostash".into(),
        onto.to_string(),
    ];
    if let Some(branch) = branch {
        args.push(branch.to_string());
    }
    run_and_classify(repo, args).await
}

pub async fn cherry_pick(repo: &Repository, oids: &[String]) -> Result<OperationOutcome> {
    let _guard = repo.write_lock().await;
    let mut args: Vec<String> = vec!["cherry-pick".into()];
    args.extend(oids.iter().cloned());
    run_and_classify(repo, args).await
}

pub async fn revert(repo: &Repository, oids: &[String], mainline: Option<u32>) -> Result<OperationOutcome> {
    let _guard = repo.write_lock().await;
    let mut args: Vec<String> = vec!["revert".into(), "--no-edit".into()];
    // Reverting a merge is ambiguous without saying which side to keep.
    if let Some(parent) = mainline {
        args.push("-m".into());
        args.push(parent.to_string());
    }
    args.extend(oids.iter().cloned());
    run_and_classify(repo, args).await
}

/// Carry on after the user resolved the conflicts.
pub async fn continue_operation(repo: &Repository) -> Result<OperationOutcome> {
    let operation = current_operation(repo).await?;
    let Some(command) = operation.as_ref().map(command_for) else {
        return Ok(OperationOutcome {
            status: OperationStatus::Completed,
            conflicted: Vec::new(),
            message: "nothing is in progress".into(),
            operation: None,
        });
    };

    let _guard = repo.write_lock().await;
    run_and_classify(repo, vec![command.into(), "--continue".into()]).await
}

pub async fn abort_operation(repo: &Repository) -> Result<OperationOutcome> {
    let operation = current_operation(repo).await?;
    let Some(command) = operation.as_ref().map(command_for) else {
        return Ok(OperationOutcome {
            status: OperationStatus::Completed,
            conflicted: Vec::new(),
            message: "nothing is in progress".into(),
            operation: None,
        });
    };

    let _guard = repo.write_lock().await;
    let out = repo
        .runner()
        .run(repo.write().args([command, "--abort"]))
        .await?
        .ok()?;

    Ok(OperationOutcome {
        status: OperationStatus::Aborted,
        conflicted: Vec::new(),
        message: out.stderr_str(),
        operation: None,
    })
}

/// Skip the commit a rebase or cherry-pick stopped on.
pub async fn skip_operation(repo: &Repository) -> Result<OperationOutcome> {
    let operation = current_operation(repo).await?;
    let Some(command) = operation.as_ref().map(command_for) else {
        return Ok(OperationOutcome {
            status: OperationStatus::Completed,
            conflicted: Vec::new(),
            message: "nothing is in progress".into(),
            operation: None,
        });
    };

    let _guard = repo.write_lock().await;
    run_and_classify(repo, vec![command.into(), "--skip".into()]).await
}

/// The git subcommand that continues or abandons an operation.
fn command_for(operation: &InProgressOperation) -> &'static str {
    match operation {
        InProgressOperation::Merge { .. } => "merge",
        InProgressOperation::Rebase { .. } => "rebase",
        InProgressOperation::CherryPick { .. } => "cherry-pick",
        InProgressOperation::Revert { .. } => "revert",
        InProgressOperation::Bisect => "bisect",
    }
}

async fn current_operation(repo: &Repository) -> Result<Option<InProgressOperation>> {
    let status = repo.status().await?;
    Ok(status.operation)
}

/// Run a command that may legitimately stop on conflicts.
async fn run_and_classify(repo: &Repository, args: Vec<String>) -> Result<OperationOutcome> {
    let out = repo.runner().run(repo.write().args(args)).await?;
    let stdout = out.stdout_str();
    let stderr = out.stderr_str();
    let combined = format!("{stdout}\n{stderr}");

    if out.success() {
        let status = if combined.contains("Already up to date") {
            OperationStatus::AlreadyUpToDate
        } else {
            OperationStatus::Completed
        };
        return Ok(OperationOutcome {
            status,
            conflicted: Vec::new(),
            message: trim(&combined),
            operation: None,
        });
    }

    // Re-read the repository: whether this was a conflict or a hard failure
    // is decided by what is actually on disk, not by parsing prose.
    let status = repo.status().await?;
    if status.has_conflicts() || status.operation.is_some() {
        return Ok(OperationOutcome {
            status: OperationStatus::Conflicted,
            conflicted: status
                .entries
                .iter()
                .filter(|e| e.conflict.is_some())
                .map(|e| e.path.clone())
                .collect(),
            message: trim(&combined),
            operation: status.operation,
        });
    }

    out.ok()?;
    unreachable!("a failed output always produces an error");
}

fn trim(text: &str) -> String {
    text.trim().to_string()
}
