//! Parser for `git stash list`.

use crate::error::Result;
use crate::model::StashEntry;

/// The `--format` string these functions parse. Field order must match
/// [`parse`] exactly.
pub const FORMAT: &str = concat!(
    "--format=%H", "%x1f", // stash commit
    "%gD", "%x1f",  // selector, e.g. stash@{0}
    "%P", "%x1f",   // parents; the first is the commit it was taken from
    "%at", "%x1f",  // time
    "%gs", // reflog subject, e.g. "WIP on main: 1a2b3c message"
);

pub fn parse(stdout: &[u8]) -> Result<Vec<StashEntry>> {
    let mut out = Vec::new();

    for (position, record) in stdout
        .split(|b| *b == 0)
        .filter(|r| !r.trim_ascii().is_empty())
        .enumerate()
    {
        let text = String::from_utf8_lossy(record);
        let mut fields = text.trim_start().split('\u{1f}');
        let (Some(oid), Some(selector), Some(parents), Some(time), subject) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next().unwrap_or_default(),
        ) else {
            continue;
        };

        // A stash commit has two or three parents: the base commit, the index
        // state, and the untracked files. Only the base matters to the graph.
        let base_oid = parents.split_whitespace().next().unwrap_or_default();

        out.push(StashEntry {
            oid: oid.trim().to_string(),
            index: parse_index(selector).unwrap_or(position as u32),
            ref_name: selector.trim().to_string(),
            base_oid: base_oid.to_string(),
            message: clean_message(subject),
            time: time.trim().parse().unwrap_or_default(),
        });
    }

    Ok(out)
}

/// Pull `0` out of `stash@{0}`.
fn parse_index(selector: &str) -> Option<u32> {
    let start = selector.find('{')? + 1;
    let end = selector.rfind('}')?;
    selector.get(start..end)?.parse().ok()
}

/// Turn `WIP on main: 1a2b3c subject` into something worth showing.
///
/// An explicit `git stash push -m` message arrives as `On main: message`, and
/// that message is what the user wrote, so it is kept whole.
fn clean_message(subject: &str) -> String {
    let subject = subject.trim_end_matches(['\n', '\r']);
    match subject.split_once(": ") {
        Some((prefix, rest)) if prefix.starts_with("WIP on ") || prefix.starts_with("On ") => {
            rest.trim().to_string()
        }
        _ => subject.trim().to_string(),
    }
}
