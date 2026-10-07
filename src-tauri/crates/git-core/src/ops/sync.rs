//! Fetch, pull and push.
//!
//! These are the only operations that talk to a network, and the only ones
//! that never time out: a slow clone is not a hung one, so the user cancels
//! instead. They take the network lock rather than the write lock, so a fetch
//! in the background never blocks staging.

use crate::error::{GitError, Result};
use crate::process::{CommandSpec, ProgressSink};
use crate::repo::Repository;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

/// One ref the remote end updated, from `--porcelain` output.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefUpdate {
    pub flag: RefUpdateFlag,
    pub from: Option<String>,
    pub to: Option<String>,
    pub ref_name: String,
    pub summary: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RefUpdateFlag {
    FastForward,
    Forced,
    Pruned,
    Tag,
    New,
    Rejected,
    UpToDate,
}

impl RefUpdateFlag {
    fn from_char(c: char) -> Self {
        match c {
            '+' => RefUpdateFlag::Forced,
            '-' => RefUpdateFlag::Pruned,
            't' => RefUpdateFlag::Tag,
            '*' => RefUpdateFlag::New,
            '!' => RefUpdateFlag::Rejected,
            '=' => RefUpdateFlag::UpToDate,
            _ => RefUpdateFlag::FastForward,
        }
    }
}

/// How `pull` should integrate what it fetched.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PullMode {
    /// Respect the user's `pull.rebase` and `pull.ff` settings.
    Config,
    Merge,
    Rebase,
    FfOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub updates: Vec<RefUpdate>,
    /// True when the operation stopped on conflicts rather than failing.
    pub conflicted: bool,
    /// Raw stderr, for the cases worth showing verbatim.
    pub message: String,
}

pub struct NetworkOptions<'a> {
    pub remote: Option<&'a str>,
    pub progress: Option<ProgressSink>,
    pub cancel: Option<CancellationToken>,
}

pub async fn fetch(repo: &Repository, options: NetworkOptions<'_>, prune: bool) -> Result<SyncOutcome> {
    let _guard = repo.network_lock().await;

    let mut args: Vec<String> = vec![
        "fetch".into(),
        "--progress".into(),
        "--porcelain".into(),
        "--tags".into(),
    ];
    if prune {
        args.push("--prune".into());
    }
    match options.remote {
        Some(remote) => args.push(remote.to_string()),
        None => args.push("--all".into()),
    }

    let out = run_network(repo, args, &options).await?.ok()?;
    Ok(SyncOutcome {
        updates: parse_fetch_porcelain(&out.stdout_str()),
        conflicted: false,
        message: out.stderr_str(),
    })
}

/// Fetch and integrate.
///
/// `pull` takes both locks: it fetches, then rewrites the worktree, and the
/// second half must not race a staging command.
/// Pull, optionally setting the working tree aside for the duration.
///
/// `autostash` is not the default: it moves the user's uncommitted work
/// without being asked, so the caller offers it only once git has refused
/// and the user has said yes.
pub async fn pull(
    repo: &Repository,
    options: NetworkOptions<'_>,
    mode: PullMode,
    autostash: bool,
) -> Result<SyncOutcome> {
    let _network = repo.network_lock().await;
    let _write = repo.write_lock().await;

    let mut args: Vec<String> = vec!["pull".into(), "--progress".into()];
    match mode {
        // Leaving the flag off is what respects the user's own configuration.
        PullMode::Config => {}
        PullMode::Merge => args.push("--no-rebase".into()),
        PullMode::Rebase => args.push("--rebase".into()),
        PullMode::FfOnly => args.push("--ff-only".into()),
    }
    if autostash {
        args.push("--autostash".into());
    }
    if let Some(remote) = options.remote {
        args.push(remote.to_string());
    }

    let out = run_network(repo, args, &options).await?;
    let stderr = out.stderr_str();
    // Exit 1 after a pull usually means conflicts, which is an outcome to
    // hand to the conflict resolver, not a failure to report.
    let conflicted = !out.success() && looks_like_conflict(&stderr);
    if !out.success() && !conflicted {
        out.ok()?;
    }

    Ok(SyncOutcome {
        updates: Vec::new(),
        conflicted,
        message: stderr,
    })
}

pub struct PushRequest<'a> {
    pub remote: &'a str,
    /// Local ref to push, usually the current branch.
    pub source: &'a str,
    /// Remote name to push to, when it differs from the source.
    pub destination: Option<&'a str>,
    pub set_upstream: bool,
    /// Overwrite the remote branch, but only if it is where we last saw it.
    pub force_with_lease: bool,
    pub delete: bool,
}

pub async fn push(
    repo: &Repository,
    request: PushRequest<'_>,
    options: NetworkOptions<'_>,
) -> Result<SyncOutcome> {
    let _guard = repo.network_lock().await;

    let mut args: Vec<String> = vec!["push".into(), "--progress".into(), "--porcelain".into()];
    if request.set_upstream {
        args.push("--set-upstream".into());
    }
    // Never a plain `--force`: force-with-lease refuses when someone else has
    // pushed since we last fetched, which is the difference between
    // overwriting your own mistake and overwriting a colleague's work.
    if request.force_with_lease {
        args.push("--force-with-lease".into());
    }
    args.push(request.remote.to_string());

    if request.delete {
        args.push("--delete".into());
        args.push(request.source.to_string());
    } else {
        args.push(match request.destination {
            Some(destination) => format!("{}:{}", request.source, destination),
            None => request.source.to_string(),
        });
    }

    let out = run_network(repo, args, &options).await?;
    let stdout = out.stdout_str();
    let updates = parse_push_porcelain(&stdout);

    if !out.success() {
        let rejected = updates
            .iter()
            .find(|u| u.flag == RefUpdateFlag::Rejected)
            .and_then(|u| u.reason.clone());
        return Err(GitError::PushRejected {
            reason: rejected.unwrap_or_else(|| first_line(&out.stderr_str())),
        });
    }

    Ok(SyncOutcome {
        updates,
        conflicted: false,
        message: out.stderr_str(),
    })
}

async fn run_network(
    repo: &Repository,
    args: Vec<String>,
    options: &NetworkOptions<'_>,
) -> Result<crate::process::Output> {
    let mut spec: CommandSpec = repo.network().args(args);
    if let Some(sink) = options.progress.clone() {
        spec = spec.with_progress(sink);
    }
    if let Some(token) = options.cancel.clone() {
        spec = spec.with_cancel(token);
    }
    repo.runner().run(spec).await
}

/// Parse `git fetch --porcelain`: `<flag> <old> <new> <local-ref>` per line.
fn parse_fetch_porcelain(stdout: &str) -> Vec<RefUpdate> {
    stdout
        .lines()
        .filter_map(|line| {
            let mut chars = line.chars();
            let flag = RefUpdateFlag::from_char(chars.next()?);
            let rest = chars.as_str().trim_start();
            let mut fields = rest.split_whitespace();
            let old = fields.next()?;
            let new = fields.next()?;
            let ref_name = fields.next()?;
            Some(RefUpdate {
                flag,
                from: non_null(old),
                to: non_null(new),
                ref_name: ref_name.to_string(),
                summary: String::new(),
                reason: None,
            })
        })
        .collect()
}

/// Parse `git push --porcelain`: `<flag>\t<from>:<to>\t<summary> (<reason>)`.
fn parse_push_porcelain(stdout: &str) -> Vec<RefUpdate> {
    stdout
        .lines()
        .filter(|line| !line.starts_with("To ") && *line != "Done")
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let flag_text = fields.next()?;
            let refs = fields.next()?;
            let rest = fields.next().unwrap_or("");

            let flag = RefUpdateFlag::from_char(flag_text.chars().next().unwrap_or(' '));
            let (from, to) = refs.split_once(':').unwrap_or((refs, refs));

            // The reason for a rejection is in parentheses after the summary.
            let (summary, reason) = match (rest.find(" ("), rest.ends_with(')')) {
                (Some(open), true) => (
                    rest[..open].to_string(),
                    Some(rest[open + 2..rest.len() - 1].to_string()),
                ),
                _ => (rest.to_string(), None),
            };

            Some(RefUpdate {
                flag,
                from: non_null(from),
                to: non_null(to),
                ref_name: to.to_string(),
                summary,
                reason,
            })
        })
        .collect()
}

fn non_null(value: &str) -> Option<String> {
    let trimmed = value.trim();
    // An all-zero id is git's way of saying "did not exist".
    if trimmed.is_empty() || trimmed.chars().all(|c| c == '0') {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn looks_like_conflict(stderr: &str) -> bool {
    let low = stderr.to_ascii_lowercase();
    low.contains("conflict") || low.contains("automatic merge failed")
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("the push was rejected")
        .to_string()
}
