//! Reading the commit log, one page at a time.

use crate::error::Result;
use crate::model::{ChangeStatus, ChangedFile, Commit, CommitDetail, LogPage};
use crate::repo::Repository;

/// Commits per page. Large enough that scrolling rarely waits, small enough
/// that the first page is instant on a big repository.
pub const PAGE_SIZE: u32 = 500;

/// Read one page of the log.
///
/// `refs` narrows the walk to the given starting points, which is how the
/// branch selector works; empty means every ref. Narrowing is done by naming
/// the refs rather than by filtering afterwards, so a deselected branch costs
/// nothing to walk.
///
/// `--topo-order` cannot stream: git walks the whole history before printing.
/// That is the price of a graph whose branches stay in one column, and it is
/// bounded by the commit-graph file, which [`write_commit_graph`] maintains.
pub async fn log_page(
    repo: &Repository,
    offset: u32,
    limit: u32,
    expected_generation: Option<&str>,
    refs: &[String],
) -> Result<LogPage> {
    let generation = generation_for(repo, refs).await?;
    let stale = expected_generation.is_some_and(|expected| expected != generation);
    // History moved under the caller: the page they asked for no longer means
    // what they think, so send back an empty page flagged stale rather than a
    // silently inconsistent one.
    if stale {
        return Ok(LogPage {
            generation,
            offset,
            total: 0,
            commits: Vec::new(),
            has_more: false,
            stale: true,
        });
    }

    let mut args = vec![
        "log".to_string(),
        "--topo-order".to_string(),
        "-z".to_string(),
        format!("--max-count={limit}"),
        format!("--skip={offset}"),
        crate::parse::log::FORMAT.to_string(),
    ];
    if refs.is_empty() {
        args.push("--all".to_string());
        args.push("--exclude=refs/stash".to_string());
    } else {
        args.extend(refs.iter().cloned());
    }
    // Stops a ref name that happens to match a file from being read as a path.
    args.push("--".to_string());
    let spec = repo.read().args(args);
    let out = repo.run_read(spec).await?.ok()?;
    let mut commits = crate::parse::log::parse(&out.stdout)?;

    // `%D` cannot tell a local branch called `origin/x` from a remote one, so
    // the real ref list decides.
    let known = super::refs::list_refs(repo).await?;
    let kinds = super::refs::ref_kinds(&known);
    for commit in &mut commits {
        crate::parse::log::refine_decorations(&mut commit.refs, &kinds);
    }

    let total = total_commits(repo, refs).await?;
    let read_so_far = offset as u64 + commits.len() as u64;
    let has_more = read_so_far < u64::from(total);

    Ok(LogPage {
        generation,
        offset,
        total,
        has_more,
        commits,
        stale: false,
    })
}

/// A token identifying the current ref set and the caller's selection.
///
/// Paging with `--skip` is only consistent while the set of starting points is
/// unchanged. Hashing the refs is far cheaper than keeping a revwalk alive
/// between calls, and a mismatch simply reloads the graph. The selection is
/// folded in too, so changing which branches are shown also invalidates the
/// pages already loaded.
pub async fn generation_for(repo: &Repository, refs: &[String]) -> Result<String> {
    let spec = repo.read().args([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
    ]);
    let out = repo.run_read(spec).await?.ok()?;

    let head = repo
        .run_read(repo.read().args(["rev-parse", "--verify", "--quiet", "HEAD"]))
        .await?
        .trimmed_stdout();

    Ok(fingerprint(&out.stdout, head.as_bytes(), refs))
}

/// The token for the unfiltered graph.
pub async fn generation(repo: &Repository) -> Result<String> {
    generation_for(repo, &[]).await
}

/// A short, stable digest. Not cryptographic: it only has to change when the
/// refs do.
fn fingerprint(all_refs: &[u8], head: &[u8], selection: &[String]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x1000_0000_01b3);
        }
    };
    mix(all_refs);
    mix(head);
    for name in selection {
        mix(name.as_bytes());
        mix(b"");
    }
    format!("{hash:016x}")
}

/// Reachable commit count, for the scrollbar.
pub async fn total_commits(repo: &Repository, refs: &[String]) -> Result<u32> {
    let mut args = vec!["rev-list".to_string(), "--count".to_string()];
    if refs.is_empty() {
        args.push("--all".to_string());
        args.push("--exclude=refs/stash".to_string());
    } else {
        args.extend(refs.iter().cloned());
    }
    let spec = repo.read().args(args);
    let out = repo.run_read(spec).await?;
    // An unborn HEAD has no commits at all, which git reports as an error.
    if !out.success() {
        return Ok(0);
    }
    Ok(out.trimmed_stdout().parse().unwrap_or(0))
}

/// One commit with the files it changed.
pub async fn commit_detail(
    repo: &Repository,
    oid: &str,
    parent: Option<&str>,
) -> Result<CommitDetail> {
    let spec = repo.read().args([
        "show",
        "--no-patch",
        "-z",
        crate::parse::log::FORMAT,
        oid,
    ]);
    let out = repo.run_read(spec).await?.ok()?;
    let mut commits = crate::parse::log::parse(&out.stdout)?;
    let mut commit: Commit = commits
        .drain(..)
        .next()
        .ok_or_else(|| crate::GitError::parse("show", "no commit in output"))?;

    let refs = super::refs::list_refs(repo).await?;
    crate::parse::log::refine_decorations(&mut commit.refs, &super::refs::ref_kinds(&refs));

    // A merge has no single "the" diff. Showing it against the first parent is
    // what the user means by "what did this merge bring in".
    let compared_to = parent
        .map(str::to_string)
        .or_else(|| commit.parents.first().cloned());
    let files = commit_files(repo, oid, compared_to.as_deref()).await?;

    Ok(CommitDetail {
        commit,
        compared_to,
        files,
    })
}

/// The files a commit changed, against `parent` or against the empty tree for
/// a root commit.
pub async fn commit_files(
    repo: &Repository,
    oid: &str,
    parent: Option<&str>,
) -> Result<Vec<ChangedFile>> {
    let mut args = vec![
        "diff-tree".to_string(),
        "-r".to_string(),
        "-z".to_string(),
        "-M".to_string(),
        "--name-status".to_string(),
        "--no-commit-id".to_string(),
    ];
    match parent {
        Some(parent) => {
            args.push(parent.to_string());
            args.push(oid.to_string());
        }
        // `--root` makes diff-tree emit the full contents of a root commit
        // instead of nothing at all.
        None => {
            args.push("--root".to_string());
            args.push(oid.to_string());
        }
    }

    let out = repo.run_read(repo.read().args(args)).await?.ok()?;
    Ok(parse_name_status(&out.stdout))
}

/// Parse `--name-status -z`: a status record, then one or two path records.
///
/// Note the order is the opposite of `status --porcelain=v2`: here the source
/// path comes first and the destination second.
fn parse_name_status(stdout: &[u8]) -> Vec<ChangedFile> {
    let mut records = stdout
        .split(|b| *b == 0)
        .filter(|r| !r.is_empty())
        .map(|r| String::from_utf8_lossy(r).into_owned());

    let mut out = Vec::new();
    while let Some(status) = records.next() {
        let status = status.trim();
        let Some(&code) = status.as_bytes().first() else {
            continue;
        };
        let change = ChangeStatus::from_code(code);
        let score = status[1..].parse::<u8>().ok().filter(|s| *s <= 100);

        if change.has_source_path() {
            let (Some(source), Some(destination)) = (records.next(), records.next()) else {
                break;
            };
            out.push(ChangedFile {
                path: destination,
                orig_path: Some(source),
                change,
                rename_score: score,
            });
        } else {
            let Some(path) = records.next() else { break };
            out.push(ChangedFile {
                path,
                orig_path: None,
                change,
                rename_score: None,
            });
        }
    }
    out
}

/// Refresh the commit-graph file so `--topo-order` stays fast.
///
/// Best effort: a failure only costs speed, never correctness.
pub async fn write_commit_graph(repo: &Repository) -> Result<()> {
    let _guard = repo.write_lock().await;
    let spec = repo
        .write()
        .args(["commit-graph", "write", "--reachable", "--changed-paths"]);
    let _ = repo.runner().run(spec).await;
    Ok(())
}
