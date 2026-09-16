//! Working tree status and HEAD resolution.

use crate::error::Result;
use crate::model::{HeadState, RepoStatus};
use crate::process::{CommandSpec, GitRunner};
use crate::repo::Repository;
use std::path::Path;

/// Resolve HEAD without a full status, for the cheap paths (opening a repo,
/// refreshing after a checkout).
pub async fn head_state(runner: &GitRunner, worktree: &Path) -> Result<HeadState> {
    // `--symbolic-full-name` is empty when HEAD is detached, which is how we
    // tell a detached HEAD from a branch named "HEAD".
    let symbolic = runner
        .run(
            CommandSpec::read(worktree).args(["rev-parse", "--symbolic-full-name", "HEAD"]),
        )
        .await?;
    let branch_ref = symbolic.trimmed_stdout();

    let oid_out = runner
        .run(CommandSpec::read(worktree).args(["rev-parse", "--verify", "--quiet", "HEAD"]))
        .await?;
    let oid = oid_out.trimmed_stdout();

    if oid.is_empty() {
        // No commit yet: the branch exists only in .git/HEAD.
        let name = branch_ref
            .strip_prefix("refs/heads/")
            .unwrap_or("main")
            .to_string();
        return Ok(HeadState::Unborn { name });
    }

    match branch_ref.strip_prefix("refs/heads/") {
        Some(name) if !name.is_empty() => Ok(HeadState::Branch {
            name: name.to_string(),
            oid,
        }),
        _ => Ok(HeadState::Detached { oid }),
    }
}

/// Full working tree status, with any in-progress operation attached.
pub async fn status(repo: &Repository) -> Result<RepoStatus> {
    let spec = repo.read().args([
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--show-stash",
        "--untracked-files=all",
        "--renames",
        "--ahead-behind",
    ]);
    let out = repo.run_read(spec).await?.ok()?;
    let mut status = crate::parse::status::parse(&out.stdout)?;
    status.operation = super::state::detect_operation(repo, &status).await?;
    Ok(status)
}
