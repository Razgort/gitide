//! Detecting a merge, rebase, cherry-pick or revert that stopped mid-flight.
//!
//! Git records these as marker files inside the git directory. They are read
//! through `rev-parse --git-path` rather than joined by hand, so linked
//! worktrees resolve correctly.

use crate::error::Result;
use crate::model::{ConflictKind, ConflictedFile, HeadState, InProgressOperation, RepoStatus};
use crate::repo::Repository;
use std::path::Path;

pub async fn detect_operation(
    repo: &Repository,
    status: &RepoStatus,
) -> Result<Option<InProgressOperation>> {
    let conflicted = conflicted_files(repo, status).await?;
    let current_label = match &status.head {
        HeadState::Branch { name, .. } => name.clone(),
        HeadState::Detached { oid } => short(oid),
        HeadState::Unborn { name } => name.clone(),
    };

    // Rebase first: a stopped rebase also writes MERGE-like state, and its
    // directory is the more specific signal.
    if let Some(op) = detect_rebase(repo, &conflicted).await? {
        return Ok(Some(op));
    }

    if read_marker(repo, "CHERRY_PICK_HEAD").await?.is_some() {
        let oid = read_marker(repo, "CHERRY_PICK_HEAD")
            .await?
            .unwrap_or_default();
        return Ok(Some(InProgressOperation::CherryPick {
            ours_label: current_label,
            theirs_label: short(&oid),
            oid,
            conflicted,
        }));
    }

    if let Some(oid) = read_marker(repo, "REVERT_HEAD").await? {
        return Ok(Some(InProgressOperation::Revert {
            ours_label: current_label,
            theirs_label: short(&oid),
            oid,
            conflicted,
        }));
    }

    if let Some(raw) = read_marker(repo, "MERGE_HEAD").await? {
        let theirs: Vec<String> = raw.lines().map(str::trim).map(str::to_string).collect();
        let message = read_marker(repo, "MERGE_MSG").await?;
        let theirs_label = theirs.first().map(|o| short(o)).unwrap_or_default();
        return Ok(Some(InProgressOperation::Merge {
            theirs,
            message,
            conflicted,
            ours_label: current_label,
            theirs_label,
        }));
    }

    if read_marker(repo, "BISECT_LOG").await?.is_some() {
        return Ok(Some(InProgressOperation::Bisect));
    }

    Ok(None)
}

async fn detect_rebase(
    repo: &Repository,
    conflicted: &[ConflictedFile],
) -> Result<Option<InProgressOperation>> {
    // Interactive and merge-based rebases use rebase-merge; the older
    // patch-based path uses rebase-apply, which is also what `git am` uses.
    for dir_name in ["rebase-merge", "rebase-apply"] {
        let dir = repo.git_path(dir_name).await?;
        if !dir.is_dir() {
            continue;
        }
        if dir_name == "rebase-apply" && !dir.join("rebasing").exists() {
            // A plain `git am` is in progress, not a rebase.
            continue;
        }

        let head_name = read_file(&dir.join("head-name"))
            .await
            .map(|s| s.trim().strip_prefix("refs/heads/").unwrap_or(&s).to_string());
        let onto = read_file(&dir.join("onto")).await.unwrap_or_default();
        let current = read_file(&dir.join("msgnum"))
            .await
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let total = read_file(&dir.join("end"))
            .await
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let stopped_oid = read_file(&dir.join("stopped-sha")).await.map(|s| s.trim().to_string());
        let interactive = dir.join("interactive").exists();

        // During a rebase "ours" is the branch being replayed onto, and
        // "theirs" is the commit being replayed. Labelling them the other way
        // round is the classic way to make users resolve backwards.
        let ours_label = if onto.is_empty() {
            "upstream".to_string()
        } else {
            short(&onto)
        };
        let theirs_label = head_name
            .clone()
            .unwrap_or_else(|| stopped_oid.as_deref().map(short).unwrap_or_default());

        return Ok(Some(InProgressOperation::Rebase {
            head_name,
            onto,
            current,
            total,
            interactive,
            stopped_oid,
            conflicted: conflicted.to_vec(),
            ours_label,
            theirs_label,
        }));
    }
    Ok(None)
}

/// Collect the three merge stages for every unmerged path.
async fn conflicted_files(repo: &Repository, status: &RepoStatus) -> Result<Vec<ConflictedFile>> {
    if !status.has_conflicts() {
        return Ok(Vec::new());
    }

    let spec = repo.read().args(["ls-files", "-u", "-z"]);
    let out = repo.run_read(spec).await?.ok()?;

    // Records look like: <mode> <oid> <stage>\t<path>
    let mut by_path: std::collections::BTreeMap<String, [Option<String>; 3]> = Default::default();
    for record in out.nul_records() {
        let text = String::from_utf8_lossy(record);
        let Some((meta, path)) = text.split_once('\t') else {
            continue;
        };
        let mut fields = meta.split_whitespace();
        let (_mode, oid, stage) = (fields.next(), fields.next(), fields.next());
        let (Some(oid), Some(stage)) = (oid, stage) else {
            continue;
        };
        let Ok(stage) = stage.parse::<usize>() else {
            continue;
        };
        if !(1..=3).contains(&stage) {
            continue;
        }
        by_path.entry(path.to_string()).or_default()[stage - 1] = Some(oid.to_string());
    }

    let kinds: std::collections::HashMap<&str, ConflictKind> = status
        .entries
        .iter()
        .filter_map(|e| e.conflict.map(|k| (e.path.as_str(), k)))
        .collect();

    Ok(by_path
        .into_iter()
        .map(|(path, [base, ours, theirs])| ConflictedFile {
            kind: kinds
                .get(path.as_str())
                .copied()
                .unwrap_or(ConflictKind::BothModified),
            path,
            base,
            ours,
            theirs,
        })
        .collect())
}

async fn read_marker(repo: &Repository, name: &str) -> Result<Option<String>> {
    let path = repo.git_path(name).await?;
    Ok(read_file(&path).await)
}

async fn read_file(path: &Path) -> Option<String> {
    tokio::fs::read_to_string(path)
        .await
        .ok()
        .map(|s| s.trim_end().to_string())
        .filter(|s| !s.is_empty())
}

fn short(oid: &str) -> String {
    oid.chars().take(7).collect()
}
