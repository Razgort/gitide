//! Listing refs, remotes and stashes.

use crate::error::Result;
use crate::model::{Ref, RefKind, Remote, StashEntry};
use crate::repo::Repository;
use std::collections::HashMap;

/// All branches, remote branches and tags, in one call.
pub async fn list_refs(repo: &Repository) -> Result<Vec<Ref>> {
    let spec = repo.read().args([
        "for-each-ref",
        crate::parse::refs::FORMAT,
        "refs/heads",
        "refs/remotes",
        "refs/tags",
    ]);
    let out = repo.run_read(spec).await?.ok()?;
    let mut refs = crate::parse::refs::parse(&out.stdout)?;

    // `refs/remotes/<remote>/HEAD` is a symbolic ref, not a branch anyone can
    // check out; showing it duplicates the branch it points at.
    refs.retain(|r| r.symref_target.is_none());
    Ok(refs)
}

/// Short name to kind, used to correct the guesses made from `%D` in the log.
pub fn ref_kinds(refs: &[Ref]) -> HashMap<String, RefKind> {
    refs.iter()
        .map(|r| (r.short_name.clone(), r.kind))
        .collect()
}

pub async fn list_remotes(repo: &Repository) -> Result<Vec<Remote>> {
    let spec = repo.read().args([
        "config",
        "-z",
        "--get-regexp",
        r"^remote\..*\.(url|pushurl)$",
    ]);
    let out = repo.run_read(spec).await?;
    // Exit code 1 simply means no remote is configured.
    if !out.success() {
        return Ok(Vec::new());
    }
    crate::parse::refs::parse_remotes(&out.stdout)
}

pub async fn list_stashes(repo: &Repository) -> Result<Vec<StashEntry>> {
    let spec = repo
        .read()
        .args(["stash", "list", "-z", crate::parse::stash::FORMAT]);
    let out = repo.run_read(spec).await?;
    if !out.success() {
        // A repository with no stash ref is not an error.
        return Ok(Vec::new());
    }
    crate::parse::stash::parse(&out.stdout)
}
