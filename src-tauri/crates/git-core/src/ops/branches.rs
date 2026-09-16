//! Branches, tags and checkout.

use crate::error::{GitError, Result};
use crate::model::HeadState;
use crate::repo::Repository;
use serde::{Deserialize, Serialize};

/// What to check out.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum CheckoutTarget {
    /// An existing local branch.
    Branch { name: String },
    /// A remote branch, which creates a local one tracking it.
    RemoteBranch { name: String },
    /// A commit or tag, which detaches HEAD.
    Detach { oid: String },
}

/// What happened, so the UI can say something useful.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutResult {
    pub head: HeadState,
    /// True when local changes were stashed to make the switch possible.
    pub stashed: bool,
}

/// Switch branches, optionally stashing local changes first.
///
/// Checking out over local changes is refused by git rather than silently
/// merging, and `WouldOverwrite` carries the file list so the UI can offer to
/// stash instead of just reporting a failure.
pub async fn checkout(
    repo: &Repository,
    target: &CheckoutTarget,
    stash_dirty: bool,
) -> Result<CheckoutResult> {
    let _guard = repo.write_lock().await;

    let mut stashed = false;
    if stash_dirty && is_dirty(repo).await? {
        let spec = repo.write().args([
            "stash",
            "push",
            "--include-untracked",
            "-m",
            "GitIDE: switching branches",
        ]);
        repo.runner().run(spec).await?.ok()?;
        stashed = true;
    }

    let args: Vec<String> = match target {
        CheckoutTarget::Branch { name } => vec!["switch".into(), name.clone()],
        // `switch --track` creates the local branch and sets its upstream in
        // one step, which is what double-clicking a remote branch should do.
        CheckoutTarget::RemoteBranch { name } => {
            let local = name.split_once('/').map(|(_, rest)| rest).unwrap_or(name);
            if branch_exists(repo, local).await? {
                vec!["switch".into(), local.to_string()]
            } else {
                vec!["switch".into(), "--track".into(), name.clone()]
            }
        }
        CheckoutTarget::Detach { oid } => vec!["switch".into(), "--detach".into(), oid.clone()],
    };

    let out = repo.runner().run(repo.write().args(args)).await?;
    if !out.success() {
        // Undo the stash we took, so a failed switch leaves nothing behind.
        if stashed {
            let pop = repo.write().args(["stash", "pop"]);
            let _ = repo.runner().run(pop).await;
        }
        out.ok()?;
    }

    // Restoring the changes on the new branch is the point of the stash.
    if stashed {
        let pop = repo.write().args(["stash", "pop"]);
        let popped = repo.runner().run(pop).await?;
        // A conflicting pop leaves the stash in place on purpose; the status
        // refresh will show the conflict.
        if !popped.success() {
            tracing::warn!(stderr = %popped.stderr_str(), "stash pop after checkout");
        }
    }

    Ok(CheckoutResult {
        head: super::status::head_state(repo.runner(), repo.worktree()).await?,
        stashed,
    })
}

pub async fn create_branch(
    repo: &Repository,
    name: &str,
    start_point: Option<&str>,
    checkout_it: bool,
) -> Result<()> {
    let _guard = repo.write_lock().await;

    let mut args: Vec<String> = if checkout_it {
        vec!["switch".into(), "-c".into(), name.to_string()]
    } else {
        vec!["branch".into(), name.to_string()]
    };
    if let Some(start) = start_point {
        args.push(start.to_string());
    }
    repo.runner().run(repo.write().args(args)).await?.ok()?;
    Ok(())
}

pub async fn delete_branch(repo: &Repository, name: &str, force: bool) -> Result<()> {
    let _guard = repo.write_lock().await;
    // `-d` refuses to delete unmerged work; the UI turns that refusal into an
    // explicit "delete anyway", which is `-D`.
    let flag = if force { "-D" } else { "-d" };
    repo.runner()
        .run(repo.write().args(["branch", flag, name]))
        .await?
        .ok()?;
    Ok(())
}

pub async fn rename_branch(repo: &Repository, old: &str, new: &str) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["branch", "-m", old, new]))
        .await?
        .ok()?;
    Ok(())
}

/// Set or clear a branch's upstream.
pub async fn set_upstream(repo: &Repository, branch: &str, upstream: Option<&str>) -> Result<()> {
    let _guard = repo.write_lock().await;
    let spec = match upstream {
        Some(target) => repo
            .write()
            .args(["branch", &format!("--set-upstream-to={target}"), branch]),
        None => repo.write().args(["branch", "--unset-upstream", branch]),
    };
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

pub async fn create_tag(
    repo: &Repository,
    name: &str,
    oid: Option<&str>,
    message: Option<&str>,
) -> Result<()> {
    let _guard = repo.write_lock().await;

    let mut args: Vec<String> = vec!["tag".into()];
    // A message makes it an annotated tag, which is its own object and can be
    // signed; without one it is a lightweight pointer.
    if let Some(text) = message.filter(|m| !m.trim().is_empty()) {
        args.push("-a".into());
        args.push("-m".into());
        args.push(text.to_string());
    }
    args.push(name.to_string());
    if let Some(oid) = oid {
        args.push(oid.to_string());
    }
    repo.runner().run(repo.write().args(args)).await?.ok()?;
    Ok(())
}

pub async fn delete_tag(repo: &Repository, name: &str) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["tag", "-d", name]))
        .await?
        .ok()?;
    Ok(())
}

/// How far a reset rewinds.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ResetMode {
    /// Move the branch only; index and worktree keep their content.
    Soft,
    /// Move the branch and reset the index; the worktree is untouched.
    Mixed,
    /// Move everything. Uncommitted work is destroyed.
    Hard,
}

impl ResetMode {
    fn flag(self) -> &'static str {
        match self {
            ResetMode::Soft => "--soft",
            ResetMode::Mixed => "--mixed",
            ResetMode::Hard => "--hard",
        }
    }
}

pub async fn reset(repo: &Repository, target: &str, mode: ResetMode) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["reset", mode.flag(), target]))
        .await?
        .ok()?;
    Ok(())
}

async fn branch_exists(repo: &Repository, name: &str) -> Result<bool> {
    let spec = repo.read().args([
        "show-ref",
        "--verify",
        "--quiet",
        &format!("refs/heads/{name}"),
    ]);
    Ok(repo.run_read(spec).await?.success())
}

/// True when the worktree or index differ from HEAD.
async fn is_dirty(repo: &Repository) -> Result<bool> {
    let spec = repo
        .read()
        .args(["status", "--porcelain", "-z", "--untracked-files=normal"]);
    let out = repo.run_read(spec).await?.ok()?;
    Ok(!out.stdout.is_empty())
}

/// Reject a name git would refuse, before running anything.
pub fn validate_branch_name(name: &str) -> Result<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidRefName {
            name: name.to_string(),
        });
    }
    let bad = trimmed.starts_with('-')
        || trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.ends_with('.')
        || trimmed.ends_with(".lock")
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.contains("@{")
        || trimmed
            .chars()
            .any(|c| c.is_control() || " ~^:?*[\\".contains(c));
    if bad {
        return Err(GitError::InvalidRefName {
            name: name.to_string(),
        });
    }
    Ok(())
}
