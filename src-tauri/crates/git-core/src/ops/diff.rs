//! Producing the diff of one file.

use crate::error::Result;
use crate::model::{DiffChange, DiffOptions, DiffTarget, FileDiff};
use crate::process::CommandSpec;
use crate::repo::Repository;

/// Refuse to render anything past these, unless the caller insists. A diff
/// this big is a scroll of noise that also freezes the editor.
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_LINES: u32 = 20_000;

pub async fn diff(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
) -> Result<FileDiff> {
    // An untracked file has nothing to compare against, so git will not diff
    // it; reading it directly gives the same shape without the `--no-index`
    // special case.
    if let DiffTarget::Untracked { path } = target {
        let absolute = repo.worktree().join(path);
        let content = tokio::fs::read(&absolute).await.unwrap_or_default();
        if content.len() as u64 > MAX_BYTES && !options.force_large {
            let mut diff = FileDiff::placeholder(path.clone(), DiffChange::Added);
            diff.too_large = true;
            diff.size_bytes = content.len() as u64;
            return Ok(diff);
        }
        return Ok(crate::parse::diff::synthesize_added(path, &content));
    }

    if !options.force_large {
        if let Some(mut oversized) = check_size(repo, target).await? {
            oversized.orig_path = target.orig_path().map(str::to_string);
            return Ok(oversized);
        }
    }

    let out = repo.run_read(build_command(repo, target, options)).await?.ok()?;
    let mut diff = crate::parse::diff::parse(&out.stdout, target.path(), target.orig_path())?;

    // A rename with no content change produces an empty body; the header alone
    // already told us what happened.
    if diff.hunks.is_empty() && target.orig_path().is_some() {
        diff.change = DiffChange::Renamed;
    }
    Ok(diff)
}

/// Shared with the patch builder: a partial patch has to be cut from the
/// very same diff the UI numbered its lines from.
pub(crate) fn build_command(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
) -> CommandSpec {
    let mut args: Vec<String> = vec!["diff".into()];

    match target {
        DiffTarget::Index { .. } => args.push("--cached".into()),
        DiffTarget::Commit { oid, parent, .. } => match parent {
            Some(parent) => {
                args.push(parent.clone());
                args.push(oid.clone());
            }
            // A root commit has no parent to compare against.
            None => {
                args.push("--root".into());
                args.push(oid.clone());
            }
        },
        DiffTarget::Stash { oid, .. } => {
            args.push(format!("{oid}^1"));
            args.push(oid.clone());
        }
        DiffTarget::Worktree { .. } | DiffTarget::Untracked { .. } => {}
    }

    args.extend([
        "--no-color".into(),
        "--no-ext-diff".into(),
        "--src-prefix=a/".into(),
        "--dst-prefix=b/".into(),
        "--find-renames".into(),
        "--patch".into(),
        format!("-U{}", options.context),
    ]);
    if options.ignore_whitespace {
        args.push("--ignore-all-space".into());
    }

    let mut spec = repo.read().args(args);
    // Passing the source path too keeps a rename recognisable; without it git
    // reports the destination as a plain addition.
    spec = match target.orig_path() {
        Some(orig) => spec.paths([target.path(), orig]),
        None => spec.paths([target.path()]),
    };
    spec
}

/// Return a placeholder when the file is too big to be worth rendering.
async fn check_size(repo: &Repository, target: &DiffTarget) -> Result<Option<FileDiff>> {
    let mut args: Vec<String> = vec!["diff".into()];
    match target {
        DiffTarget::Index { .. } => args.push("--cached".into()),
        DiffTarget::Commit { oid, parent, .. } => match parent {
            Some(parent) => {
                args.push(parent.clone());
                args.push(oid.clone());
            }
            None => {
                args.push("--root".into());
                args.push(oid.clone());
            }
        },
        DiffTarget::Stash { oid, .. } => {
            args.push(format!("{oid}^1"));
            args.push(oid.clone());
        }
        _ => {}
    }
    args.push("--numstat".into());
    args.push("-z".into());

    let spec = repo.read().args(args).paths([target.path()]);
    let out = repo.run_read(spec).await?;
    if !out.success() {
        return Ok(None);
    }

    // `--numstat -z` writes `added\tdeleted\tpath\0`; a dash in either count
    // is how git reports a binary file.
    let text = out.stdout_str();
    let Some(record) = text.split('\0').find(|r| !r.trim().is_empty()) else {
        return Ok(None);
    };
    let mut fields = record.split('\t');
    let (Some(added), Some(deleted)) = (fields.next(), fields.next()) else {
        return Ok(None);
    };

    if added == "-" || deleted == "-" {
        let mut diff = FileDiff::placeholder(target.path().to_string(), DiffChange::Modified);
        diff.is_binary = true;
        return Ok(Some(diff));
    }

    let total: u32 = added.parse().unwrap_or(0) + deleted.parse().unwrap_or(0);
    if total > MAX_LINES {
        let mut diff = FileDiff::placeholder(target.path().to_string(), DiffChange::Modified);
        diff.too_large = true;
        diff.additions = added.parse().unwrap_or(0);
        diff.deletions = deleted.parse().unwrap_or(0);
        return Ok(Some(diff));
    }

    Ok(None)
}

/// The file as it sits in the worktree, for the side-by-side view.
///
/// A revision cannot name the working copy, and a file that is not there
/// is an empty side rather than an error: that is what a deletion looks
/// like from this end.
pub async fn worktree_file(repo: &Repository, path: &str) -> Result<String> {
    let absolute = repo.worktree().join(path);
    let bytes = tokio::fs::read(&absolute).await.unwrap_or_default();
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The full content of a file at a revision, for the side-by-side view.
pub async fn file_at(repo: &Repository, revision: &str, path: &str) -> Result<String> {
    let spec = repo.read().args(["show", &format!("{revision}:{path}")]);
    let out = repo.run_read(spec).await?;
    // A file that does not exist at that revision is an empty side, not an
    // error: that is exactly what an added or deleted file looks like.
    if !out.success() {
        return Ok(String::new());
    }
    Ok(out.stdout_str())
}
