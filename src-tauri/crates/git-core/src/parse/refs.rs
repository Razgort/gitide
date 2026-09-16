//! Parser for `git for-each-ref`.
//!
//! `for-each-ref` has no `-z`, so records are terminated by the ASCII record
//! separator and fields inside them by NUL. One invocation covers branches,
//! remote branches, tags, upstream tracking and which branch is checked out.

use crate::error::Result;
use crate::model::{Ref, RefKind, Remote, Upstream};

const FIELD: char = '\u{0}';
const RECORD: char = '\u{1e}';

/// The `--format` string these functions parse. Field order must match
/// [`parse_record`] exactly.
pub const FORMAT: &str = concat!(
    "--format=%(refname)%00",
    "%(objectname)%00",
    "%(objecttype)%00",
    "%(*objectname)%00",
    "%(upstream)%00",
    "%(upstream:track,nobracket)%00",
    "%(upstream:remotename)%00",
    "%(HEAD)%00",
    "%(symref)%00",
    "%(worktreepath)%00",
    "%(committerdate:unix)%00",
    "%(subject)%1e",
);

pub fn parse(stdout: &[u8]) -> Result<Vec<Ref>> {
    let text = String::from_utf8_lossy(stdout);
    Ok(text
        .split(RECORD)
        .map(str::trim_start)
        .filter(|record| !record.trim().is_empty())
        .filter_map(parse_record)
        .collect())
}

fn parse_record(record: &str) -> Option<Ref> {
    let f: Vec<&str> = record.split(FIELD).collect();
    if f.len() < 12 {
        return None;
    }

    let full_name = f[0].to_string();
    let (kind, short_name, remote) = classify(&full_name);
    let peeled = f[3].trim();
    let upstream_ref = f[4].trim();
    let track = f[5].trim();

    Some(Ref {
        short_name,
        kind,
        oid: f[1].to_string(),
        // `%(*objectname)` is only set for annotated tags.
        peeled_oid: (!peeled.is_empty()).then(|| peeled.to_string()),
        upstream: (!upstream_ref.is_empty()).then(|| parse_upstream(upstream_ref, f[6], track)),
        is_head: f[7].trim() == "*",
        remote,
        worktree_path: non_empty(f[9]),
        symref_target: non_empty(f[8]),
        committer_time: f[10].trim().parse().unwrap_or_default(),
        subject: f[11].trim_end_matches('\n').to_string(),
        full_name,
    })
}

/// Decode `%(upstream:track,nobracket)`: `ahead 2`, `ahead 1, behind 3`,
/// `gone`, or empty when the branch is level with its upstream.
fn parse_upstream(full_name: &str, remote: &str, track: &str) -> Upstream {
    let mut ahead = 0;
    let mut behind = 0;
    let gone = track == "gone";

    for part in track.split(',') {
        let part = part.trim();
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.trim().parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.trim().parse().unwrap_or(0);
        }
    }

    Upstream {
        full_name: full_name.to_string(),
        remote: remote.trim().to_string(),
        ahead,
        behind,
        gone,
    }
}

/// Split a full ref name into its kind, display name and remote.
fn classify(full_name: &str) -> (RefKind, String, Option<String>) {
    if let Some(rest) = full_name.strip_prefix("refs/heads/") {
        return (RefKind::LocalBranch, rest.to_string(), None);
    }
    if let Some(rest) = full_name.strip_prefix("refs/remotes/") {
        // The first segment is the remote name; the branch after it may itself
        // contain slashes, so only the first separator is significant.
        let remote = rest.split_once('/').map(|(r, _)| r).unwrap_or(rest);
        return (
            RefKind::RemoteBranch,
            rest.to_string(),
            Some(remote.to_string()),
        );
    }
    if let Some(rest) = full_name.strip_prefix("refs/tags/") {
        return (RefKind::Tag, rest.to_string(), None);
    }
    if full_name.starts_with("refs/stash") {
        return (RefKind::Stash, "stash".to_string(), None);
    }
    (RefKind::LocalBranch, full_name.to_string(), None)
}

fn non_empty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Parse `git config -z --get-regexp` output into remotes.
///
/// Records are NUL-separated, each holding `key\nvalue`.
pub fn parse_remotes(stdout: &[u8]) -> Result<Vec<Remote>> {
    use std::collections::BTreeMap;

    let mut urls: BTreeMap<String, (Option<String>, Option<String>)> = BTreeMap::new();

    for record in stdout.split(|b| *b == 0) {
        if record.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(record);
        let Some((key, value)) = text.split_once('\n') else {
            continue;
        };
        let Some(rest) = key.strip_prefix("remote.") else {
            continue;
        };
        // The remote name may contain dots, so split on the last one.
        let Some((name, field)) = rest.rsplit_once('.') else {
            continue;
        };
        let entry = urls.entry(name.to_string()).or_default();
        match field {
            "url" => entry.0 = Some(value.trim().to_string()),
            "pushurl" => entry.1 = Some(value.trim().to_string()),
            _ => {}
        }
    }

    Ok(urls
        .into_iter()
        .filter_map(|(name, (fetch, push))| {
            Some(Remote {
                name,
                fetch_url: fetch?,
                push_url: push,
            })
        })
        .collect())
}
