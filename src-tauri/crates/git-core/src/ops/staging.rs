//! Staging, unstaging, discarding and committing.
//!
//! Every function here mutates the index, HEAD or the worktree, so each takes
//! the repository's write lock for the whole of its git invocation. That is
//! what stops two of our own commands racing for `index.lock`.

use crate::error::{GitError, Result};
use crate::model::HeadState;
use crate::repo::Repository;

/// Stage whole files.
///
/// `add -A` rather than `add` so a deletion is staged as a deletion instead of
/// being silently skipped.
pub async fn stage_files(repo: &Repository, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let _guard = repo.write_lock().await;
    let spec = repo.write().args(["add", "-A"]).paths(paths);
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

pub async fn stage_all(repo: &Repository) -> Result<()> {
    let _guard = repo.write_lock().await;
    let spec = repo.write().args(["add", "-A"]);
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

/// Unstage whole files, restoring the index entry from HEAD.
pub async fn unstage_files(repo: &Repository, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let _guard = repo.write_lock().await;
    let unborn = matches!(head_state(repo).await?, HeadState::Unborn { .. });

    // With no commit yet there is nothing to restore from, so the only way to
    // unstage is to drop the index entry entirely.
    let spec = if unborn {
        repo.write().args(["rm", "--cached", "-r", "-q"]).paths(paths)
    } else {
        repo.write().args(["restore", "--staged"]).paths(paths)
    };
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

pub async fn unstage_all(repo: &Repository) -> Result<()> {
    let _guard = repo.write_lock().await;
    let unborn = matches!(head_state(repo).await?, HeadState::Unborn { .. });
    let spec = if unborn {
        repo.write().args(["rm", "--cached", "-r", "-q", "."])
    } else {
        repo.write().args(["reset", "-q"])
    };
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

/// Throw away worktree changes.
///
/// Tracked files are restored from the index; untracked ones are deleted,
/// which is why the caller must confirm first.
pub async fn discard_files(
    repo: &Repository,
    paths: &[String],
    untracked: &[String],
) -> Result<()> {
    if paths.is_empty() && untracked.is_empty() {
        return Ok(());
    }
    let _guard = repo.write_lock().await;

    if !paths.is_empty() {
        let spec = repo.write().args(["restore", "--worktree"]).paths(paths);
        repo.runner().run(spec).await?.ok()?;
    }
    if !untracked.is_empty() {
        // `-f` is required for clean to do anything; `-d` also removes the
        // directories that only contained those files.
        let spec = repo.write().args(["clean", "-f", "-d", "-q"]).paths(untracked);
        repo.runner().run(spec).await?.ok()?;
    }
    Ok(())
}

pub struct CommitRequest<'a> {
    pub message: &'a str,
    pub amend: bool,
    pub no_verify: bool,
}

/// Create a commit, returning its id.
///
/// The message goes in on stdin: it can contain anything, and Windows command
/// lines have both quoting rules and a length limit.
pub async fn commit(repo: &Repository, request: CommitRequest<'_>) -> Result<String> {
    if request.message.trim().is_empty() {
        return Err(GitError::parse("commit", "the message is empty"));
    }

    let _guard = repo.write_lock().await;

    let mut args = vec!["commit".to_string(), "-F".to_string(), "-".to_string()];
    if request.amend {
        args.push("--amend".to_string());
    }
    if request.no_verify {
        args.push("--no-verify".to_string());
    }
    // Amending a commit whose content is unchanged is a legitimate way to
    // reword it, so an empty staged tree is only an error for a new commit.
    if request.amend {
        args.push("--allow-empty".to_string());
    }

    let spec = repo
        .write()
        .args(args)
        .stdin(request.message.as_bytes().to_vec());
    repo.runner().run(spec).await?.ok()?;

    let head = repo
        .runner()
        .run(repo.read().args(["rev-parse", "HEAD"]))
        .await?
        .ok()?;
    Ok(head.trimmed_stdout())
}

/// The message to prefill the editor with.
///
/// A merge or a revert leaves a prepared message; `commit.template` is a
/// project convention. Either beats an empty box.
pub async fn commit_template(repo: &Repository) -> Result<Option<String>> {
    for name in ["MERGE_MSG", "SQUASH_MSG"] {
        let path = repo.git_path(name).await?;
        if let Ok(text) = tokio::fs::read_to_string(&path).await {
            let trimmed = strip_comments(&text);
            if !trimmed.is_empty() {
                return Ok(Some(trimmed));
            }
        }
    }

    let configured = repo
        .run_read(repo.read().args(["config", "--get", "commit.template"]))
        .await?;
    if configured.success() {
        let path = configured.trimmed_stdout();
        if !path.is_empty() {
            let absolute = repo.worktree().join(&path);
            if let Ok(text) = tokio::fs::read_to_string(&absolute).await {
                let trimmed = strip_comments(&text);
                if !trimmed.is_empty() {
                    return Ok(Some(trimmed));
                }
            }
        }
    }
    Ok(None)
}

/// The message of HEAD, for prefilling an amend.
pub async fn head_message(repo: &Repository) -> Result<Option<String>> {
    let out = repo
        .run_read(repo.read().args(["log", "-1", "--format=%B"]))
        .await?;
    if !out.success() {
        return Ok(None);
    }
    let text = out.stdout_str().trim_end().to_string();
    Ok((!text.is_empty()).then_some(text))
}

fn strip_comments(text: &str) -> String {
    text.lines()
        .filter(|line| !line.starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

async fn head_state(repo: &Repository) -> Result<HeadState> {
    super::status::head_state(repo.runner(), repo.worktree()).await
}
