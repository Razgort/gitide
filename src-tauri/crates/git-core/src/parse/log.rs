//! Parser for `git log` with a custom NUL-separated format.
//!
//! Commit messages contain newlines and may contain almost anything else, so
//! records are separated by NUL (`-z`) and fields inside a record by the ASCII
//! unit separator (`%x1f`). Neither can appear in a commit message, which is
//! what makes the format unambiguous.

use crate::error::{GitError, Result};
use crate::model::{Commit, RefDecoration, RefKind, Signature};

/// Field separator inside one record.
pub const FIELD: u8 = 0x1f;

/// The `--format` string these functions parse. Field order must match
/// [`parse_record`] exactly.
pub const FORMAT: &str = concat!(
    "--format=%H", "%x1f", // oid
    "%P", "%x1f", // parent oids, space separated
    "%an", "%x1f", "%ae", "%x1f", "%at", "%x1f", // author
    "%cn", "%x1f", "%ce", "%x1f", "%ct", "%x1f", // committer
    "%D", "%x1f", // ref decorations
    "%s", "%x1f", // subject
    "%b", // body
);

pub fn parse(stdout: &[u8]) -> Result<Vec<Commit>> {
    stdout
        .split(|b| *b == 0)
        .filter(|record| !record.is_empty())
        .map(parse_record)
        .collect()
}

fn parse_record(record: &[u8]) -> Result<Commit> {
    let mut fields = record.split(|b| *b == FIELD);
    let mut next = |name: &str| -> Result<String> {
        fields
            .next()
            .map(|f| String::from_utf8_lossy(f).into_owned())
            .ok_or_else(|| GitError::parse("log", format!("missing field {name}")))
    };

    // `git log -z` separates records with NUL but the first record of a page
    // can carry a leading newline from the previous body; trim it off the oid.
    let oid = next("oid")?.trim().to_string();
    let parents = next("parents")?
        .split_whitespace()
        .map(str::to_string)
        .collect();
    let author = Signature {
        name: next("author name")?,
        email: next("author email")?,
        time: next("author time")?.trim().parse().unwrap_or_default(),
    };
    let committer = Signature {
        name: next("committer name")?,
        email: next("committer email")?,
        time: next("committer time")?.trim().parse().unwrap_or_default(),
    };
    let refs = parse_decorations(&next("refs")?);
    let subject = next("subject")?;
    // The body is the last field and may be absent for a one-line message.
    let body = fields
        .next()
        .map(|f| String::from_utf8_lossy(f).trim_end().to_string())
        .unwrap_or_default();

    Ok(Commit {
        oid,
        parents,
        author,
        committer,
        subject,
        body,
        refs,
    })
}

/// Parse `%D`, which looks like `HEAD -> main, origin/main, tag: v1.0`.
///
/// The kinds are guessed from shape here; callers that have the real ref list
/// refine them with [`refine_decorations`].
pub fn parse_decorations(raw: &str) -> Vec<RefDecoration> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    for entry in raw.split(", ") {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        if let Some(tag) = entry.strip_prefix("tag: ") {
            out.push(RefDecoration {
                kind: RefKind::Tag,
                name: tag.to_string(),
                is_head: false,
            });
        } else if let Some(branch) = entry.strip_prefix("HEAD -> ") {
            out.push(RefDecoration {
                kind: RefKind::LocalBranch,
                name: branch.to_string(),
                is_head: true,
            });
        } else if entry == "HEAD" {
            // Detached: HEAD decorates the commit without naming a branch.
            out.push(RefDecoration {
                kind: RefKind::Head,
                name: "HEAD".to_string(),
                is_head: true,
            });
        } else {
            out.push(RefDecoration {
                kind: RefKind::LocalBranch,
                name: entry.to_string(),
                is_head: false,
            });
        }
    }
    out
}

/// Correct the guessed decoration kinds using the real ref list.
///
/// A branch may legitimately be called `origin/something`, so the name alone
/// cannot tell a local branch from a remote one. `known` maps a short name to
/// its kind, built from `for-each-ref`.
pub fn refine_decorations(
    decorations: &mut [RefDecoration],
    known: &std::collections::HashMap<String, RefKind>,
) {
    for decoration in decorations {
        if decoration.kind == RefKind::Head || decoration.kind == RefKind::Tag {
            continue;
        }
        if let Some(kind) = known.get(&decoration.name) {
            decoration.kind = *kind;
        }
    }
}
