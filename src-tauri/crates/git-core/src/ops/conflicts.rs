//! Reading and resolving merge conflicts.
//!
//! A conflicted path has up to three versions in the index: stage 1 is the
//! common ancestor, stage 2 is our side, stage 3 is theirs. A stage missing
//! means that side added or deleted the file, which is why every version here
//! is optional rather than a plain string.

use crate::error::{GitError, Result};
use crate::repo::Repository;
use serde::{Deserialize, Serialize};

/// The three sides of a conflict, plus what is on disk right now.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictVersions {
    pub path: String,
    /// The common ancestor, absent when both sides added the file.
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
    /// The working copy, which still carries the conflict markers.
    pub worktree: Option<String>,
    /// True when any side is binary, so there is nothing to merge by hand.
    pub is_binary: bool,
    /// Labels resolved from the operation in progress, because "ours" and
    /// "theirs" swap meaning during a rebase.
    pub ours_label: String,
    pub theirs_label: String,
}

/// How to settle one conflicted path.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
pub enum Resolution {
    /// Keep our side whole.
    Ours,
    /// Keep their side whole.
    Theirs,
    /// Keep the exact text the user produced in the editor.
    Content { text: String },
    /// Agree with the side that deleted the file.
    DeleteFile,
    /// Put the conflict markers back, undoing a resolution.
    Restore,
}

pub async fn versions(repo: &Repository, path: &str) -> Result<ConflictVersions> {
    let status = repo.status().await?;
    let operation = status.operation.as_ref();

    let (ours_label, theirs_label) = match operation {
        Some(crate::model::InProgressOperation::Merge {
            ours_label,
            theirs_label,
            ..
        })
        | Some(crate::model::InProgressOperation::Rebase {
            ours_label,
            theirs_label,
            ..
        })
        | Some(crate::model::InProgressOperation::CherryPick {
            ours_label,
            theirs_label,
            ..
        })
        | Some(crate::model::InProgressOperation::Revert {
            ours_label,
            theirs_label,
            ..
        }) => (ours_label.clone(), theirs_label.clone()),
        _ => ("ours".to_string(), "theirs".to_string()),
    };

    let base = stage_content(repo, 1, path).await?;
    let ours = stage_content(repo, 2, path).await?;
    let theirs = stage_content(repo, 3, path).await?;

    let worktree = tokio::fs::read(repo.worktree().join(path))
        .await
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());

    // A NUL byte is how git itself decides a file is binary.
    let is_binary = [&base, &ours, &theirs, &worktree]
        .iter()
        .any(|side| side.as_ref().is_some_and(|text| text.contains('\0')));

    Ok(ConflictVersions {
        path: path.to_string(),
        base,
        ours,
        theirs,
        worktree,
        is_binary,
        ours_label,
        theirs_label,
    })
}

pub async fn resolve(repo: &Repository, path: &str, resolution: &Resolution) -> Result<()> {
    let _guard = repo.write_lock().await;

    match resolution {
        Resolution::Ours | Resolution::Theirs => {
            let side = if matches!(resolution, Resolution::Ours) {
                "--ours"
            } else {
                "--theirs"
            };
            let out = repo
                .runner()
                .run(repo.write().args(["checkout", side]).paths([path]))
                .await?;
            // A side that deleted the file has no version to check out; the
            // resolution is then to remove it.
            if !out.success() {
                return remove_path(repo, path).await;
            }
            stage(repo, path).await
        }

        Resolution::Content { text } => {
            let absolute = repo.worktree().join(path);
            if let Some(parent) = absolute.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            // Written verbatim: the user's editor is the authority on the
            // final bytes, including its line endings. `git add` applies the
            // repository's own normalization afterwards.
            tokio::fs::write(&absolute, text.as_bytes()).await?;
            stage(repo, path).await
        }

        Resolution::DeleteFile => remove_path(repo, path).await,

        Resolution::Restore => {
            // Rewrites the working copy with the conflict markers, which is
            // the only way back once a resolution has been staged.
            repo.runner()
                .run(
                    repo.write()
                        .args(["checkout", "--merge", "--conflict=merge"])
                        .paths([path]),
                )
                .await?
                .ok()?;
            Ok(())
        }
    }
}

/// Mark every conflicted path resolved with the same side.
pub async fn resolve_all(repo: &Repository, resolution: &Resolution) -> Result<Vec<String>> {
    let status = repo.status().await?;
    let paths: Vec<String> = status
        .entries
        .iter()
        .filter(|e| e.conflict.is_some())
        .map(|e| e.path.clone())
        .collect();

    for path in &paths {
        resolve(repo, path, resolution).await?;
    }
    Ok(paths)
}

/// Read one merge stage, or `None` when that side has no such file.
async fn stage_content(repo: &Repository, stage: u8, path: &str) -> Result<Option<String>> {
    let spec = repo.read().args(["show", &format!(":{stage}:{path}")]);
    let out = repo.run_read(spec).await?;
    if !out.success() {
        return Ok(None);
    }
    Ok(Some(out.stdout_str()))
}

async fn stage(repo: &Repository, path: &str) -> Result<()> {
    repo.runner()
        .run(repo.write().args(["add", "--"]).arg(path))
        .await?
        .ok()?;
    Ok(())
}

async fn remove_path(repo: &Repository, path: &str) -> Result<()> {
    let out = repo
        .runner()
        .run(repo.write().args(["rm", "-f", "--"]).arg(path))
        .await?;
    if out.success() {
        return Ok(());
    }
    // The file may already be gone from disk; dropping the index entry is
    // still what records the resolution.
    repo.runner()
        .run(repo.write().args(["rm", "--cached", "-f", "--"]).arg(path))
        .await?
        .ok()
        .map(|_| ())
        .map_err(|_| GitError::Conflicts {
            files: vec![path.to_string()],
        })
}
