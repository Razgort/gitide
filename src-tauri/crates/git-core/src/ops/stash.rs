//! Stashing and restoring work in progress.

use crate::error::Result;
use crate::repo::Repository;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StashOutcome {
    /// Files left conflicted by an apply or a pop.
    pub conflicted: Vec<String>,
    pub message: String,
}

pub struct StashRequest<'a> {
    pub message: Option<&'a str>,
    pub include_untracked: bool,
    /// Leave the staged changes in the index as well as stashing them.
    pub keep_index: bool,
    /// Stash only these paths; empty means everything.
    pub paths: &'a [String],
}

pub async fn push(repo: &Repository, request: StashRequest<'_>) -> Result<StashOutcome> {
    let _guard = repo.write_lock().await;

    let mut args: Vec<String> = vec!["stash".into(), "push".into()];
    if request.include_untracked {
        args.push("--include-untracked".into());
    }
    if request.keep_index {
        args.push("--keep-index".into());
    }
    if let Some(text) = request.message.filter(|m| !m.trim().is_empty()) {
        args.push("-m".into());
        args.push(text.to_string());
    }

    let mut spec = repo.write().args(args);
    if !request.paths.is_empty() {
        spec = spec.paths(request.paths);
    }

    let out = repo.runner().run(spec).await?.ok()?;
    Ok(StashOutcome {
        conflicted: Vec::new(),
        message: out.stderr_str(),
    })
}

/// Restore a stash, optionally dropping it afterwards.
///
/// Applying by commit id rather than by `stash@{n}` is race-free: the index
/// shifts as soon as anything else touches the stash list.
pub async fn apply(repo: &Repository, oid: &str, pop: bool) -> Result<StashOutcome> {
    let _guard = repo.write_lock().await;

    let out = repo
        .runner()
        .run(repo.write().args(["stash", "apply", oid]))
        .await?;

    let status = repo.status().await?;
    let conflicted: Vec<String> = status
        .entries
        .iter()
        .filter(|e| e.conflict.is_some())
        .map(|e| e.path.clone())
        .collect();

    let message = out.stderr_str();
    let succeeded = out.success();
    // A conflicting apply is an outcome to hand to the resolver; anything
    // else that failed is a real error.
    if !succeeded && conflicted.is_empty() {
        out.ok()?;
    }

    // `pop` is apply plus drop, and git refuses to drop when the apply
    // conflicted, so keeping the stash is both correct and what git does.
    if pop && conflicted.is_empty() {
        drop_stash(repo, oid).await?;
    }

    Ok(StashOutcome {
        conflicted,
        message,
    })
}

pub async fn drop_stash(repo: &Repository, oid: &str) -> Result<()> {
    // Resolve the reflog position now: `stash drop` needs `stash@{n}`, and n
    // shifts whenever another stash is added or removed.
    let selector = selector_for(repo, oid).await?;
    let Some(selector) = selector else {
        return Ok(());
    };
    repo.runner()
        .run(repo.write().args(["stash", "drop", &selector]))
        .await?
        .ok()?;
    Ok(())
}

pub async fn clear(repo: &Repository) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["stash", "clear"]))
        .await?
        .ok()?;
    Ok(())
}

/// Turn a stash commit id into its current `stash@{n}` selector.
async fn selector_for(repo: &Repository, oid: &str) -> Result<Option<String>> {
    let entries = super::refs::list_stashes(repo).await?;
    Ok(entries
        .into_iter()
        .find(|entry| entry.oid == oid)
        .map(|entry| entry.ref_name))
}
