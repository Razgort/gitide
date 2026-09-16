//! Parser for `git status --porcelain=v2 -z --branch`.
//!
//! The format is NUL-separated records. Header records start with `# `, and
//! entry records are distinguished by their first byte:
//!
//! ```text
//! 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
//! 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>  then <origPath> as the NEXT record
//! u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
//! ? <path>
//! ! <path>
//! ```
//!
//! The rename record is the trap: its source path is a separate NUL-terminated
//! record that follows, and the destination comes first, which is the opposite
//! order from `git diff --name-status -z`.

use crate::error::{GitError, Result};
use crate::model::{ConflictKind, FileStatus, HeadState, RepoStatus, StatusEntry};

/// Header fields gathered while scanning, before the final assembly.
#[derive(Default)]
struct Headers {
    oid: Option<String>,
    head: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    stash: u32,
}

pub fn parse(stdout: &[u8]) -> Result<RepoStatus> {
    let mut records = stdout.split(|b| *b == 0).peekable();
    let mut headers = Headers::default();
    let mut entries = Vec::new();

    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        match record[0] {
            b'#' => parse_header(record, &mut headers),
            b'1' => entries.push(parse_ordinary(record)?),
            b'2' => {
                // The source path of the rename is the next record.
                let orig = records
                    .next()
                    .ok_or_else(|| GitError::parse("status", "rename record has no source path"))?;
                entries.push(parse_rename(record, orig)?);
            }
            b'u' => entries.push(parse_unmerged(record)?),
            b'?' => entries.push(simple_entry(record, FileStatus::Untracked)?),
            b'!' => entries.push(simple_entry(record, FileStatus::Ignored)?),
            _ => {
                return Err(GitError::parse(
                    "status",
                    format!("unknown record type {:?}", record[0] as char),
                ))
            }
        }
    }

    let head = match (headers.head.as_deref(), headers.oid.as_deref()) {
        (Some("(detached)"), Some(oid)) => HeadState::Detached {
            oid: oid.to_string(),
        },
        (Some(name), Some("(initial)")) => HeadState::Unborn {
            name: name.to_string(),
        },
        (Some(name), Some(oid)) => HeadState::Branch {
            name: name.to_string(),
            oid: oid.to_string(),
        },
        _ => {
            return Err(GitError::parse(
                "status",
                "missing branch.head or branch.oid header",
            ))
        }
    };

    Ok(RepoStatus {
        head,
        upstream: headers.upstream,
        ahead: headers.ahead,
        behind: headers.behind,
        stash_count: headers.stash,
        entries,
        operation: None,
    })
}

fn parse_header(record: &[u8], out: &mut Headers) {
    let Ok(text) = std::str::from_utf8(record) else {
        return;
    };
    let Some(rest) = text.strip_prefix("# ") else {
        return;
    };
    let mut parts = rest.splitn(2, ' ');
    let (Some(key), Some(value)) = (parts.next(), parts.next()) else {
        return;
    };
    match key {
        "branch.oid" => out.oid = Some(value.to_string()),
        "branch.head" => out.head = Some(value.to_string()),
        "branch.upstream" => out.upstream = Some(value.to_string()),
        "branch.ab" => {
            for token in value.split_whitespace() {
                let (sign, digits) = token.split_at(1);
                let n: u32 = digits.parse().unwrap_or(0);
                match sign {
                    "+" => out.ahead = n,
                    "-" => out.behind = n,
                    _ => {}
                }
            }
        }
        "stash" => out.stash = value.trim().parse().unwrap_or(0),
        _ => {}
    }
}

/// Split off the leading fixed-width fields, returning them plus the path,
/// which may contain spaces and so must be taken as the remainder.
fn split_fields(record: &[u8], field_count: usize, context: &str) -> Result<(Vec<String>, String)> {
    let text = std::str::from_utf8(record)
        .map_err(|e| GitError::parse(context, format!("record is not utf-8: {e}")))?;
    let mut fields = Vec::with_capacity(field_count);
    let mut rest = text;
    for _ in 0..field_count {
        let idx = rest
            .find(' ')
            .ok_or_else(|| GitError::parse(context, "record has too few fields"))?;
        fields.push(rest[..idx].to_string());
        rest = &rest[idx + 1..];
    }
    Ok((fields, rest.to_string()))
}

fn xy(field: &str, context: &str) -> Result<(u8, u8)> {
    let bytes = field.as_bytes();
    if bytes.len() < 2 {
        return Err(GitError::parse(context, "malformed XY field"));
    }
    Ok((bytes[0], bytes[1]))
}

fn parse_ordinary(record: &[u8]) -> Result<StatusEntry> {
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    let (fields, path) = split_fields(record, 8, "status.ordinary")?;
    let (x, y) = xy(&fields[1], "status.ordinary")?;
    Ok(StatusEntry {
        path,
        orig_path: None,
        index_status: status_or_unmodified(x),
        worktree_status: status_or_unmodified(y),
        conflict: None,
        is_submodule: fields[2].starts_with('S'),
        rename_score: None,
    })
}

fn parse_rename(record: &[u8], orig: &[u8]) -> Result<StatusEntry> {
    // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>
    let (fields, path) = split_fields(record, 9, "status.rename")?;
    let (x, y) = xy(&fields[1], "status.rename")?;
    let score = fields[8]
        .get(1..)
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|s| *s <= 100);
    let orig_path = String::from_utf8_lossy(orig).into_owned();
    Ok(StatusEntry {
        path,
        orig_path: Some(orig_path),
        index_status: status_or_unmodified(x),
        worktree_status: status_or_unmodified(y),
        conflict: None,
        is_submodule: fields[2].starts_with('S'),
        rename_score: score,
    })
}

fn parse_unmerged(record: &[u8]) -> Result<StatusEntry> {
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    let (fields, path) = split_fields(record, 10, "status.unmerged")?;
    let (x, y) = xy(&fields[1], "status.unmerged")?;
    Ok(StatusEntry {
        path,
        orig_path: None,
        index_status: FileStatus::Unmerged,
        worktree_status: FileStatus::Unmerged,
        conflict: ConflictKind::from_xy(x, y),
        is_submodule: fields[2].starts_with('S'),
        rename_score: None,
    })
}

fn simple_entry(record: &[u8], status: FileStatus) -> Result<StatusEntry> {
    let text = String::from_utf8_lossy(record);
    let path = text
        .get(2..)
        .ok_or_else(|| GitError::parse("status.simple", "record has no path"))?
        .to_string();
    Ok(StatusEntry {
        path,
        orig_path: None,
        index_status: FileStatus::Unmodified,
        worktree_status: status,
        conflict: None,
        is_submodule: false,
        rename_score: None,
    })
}

fn status_or_unmodified(code: u8) -> FileStatus {
    if code == b'.' {
        FileStatus::Unmodified
    } else {
        FileStatus::from_code(code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a NUL-separated stream the way git writes it.
    fn stream(records: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        for r in records {
            out.extend_from_slice(r.as_bytes());
            out.push(0);
        }
        out
    }

    #[test]
    fn reads_branch_headers() {
        let data = stream(&[
            "# branch.oid abc123",
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +2 -3",
            "# stash 4",
        ]);
        let s = parse(&data).unwrap();
        assert_eq!(
            s.head,
            HeadState::Branch {
                name: "main".into(),
                oid: "abc123".into()
            }
        );
        assert_eq!(s.upstream.as_deref(), Some("origin/main"));
        assert_eq!((s.ahead, s.behind, s.stash_count), (2, 3, 4));
    }

    #[test]
    fn detects_detached_and_unborn_head() {
        let detached = stream(&["# branch.oid deadbeef", "# branch.head (detached)"]);
        assert_eq!(
            parse(&detached).unwrap().head,
            HeadState::Detached {
                oid: "deadbeef".into()
            }
        );

        let unborn = stream(&["# branch.oid (initial)", "# branch.head main"]);
        assert_eq!(
            parse(&unborn).unwrap().head,
            HeadState::Unborn { name: "main".into() }
        );
    }

    #[test]
    fn splits_index_and_worktree_status() {
        let data = stream(&[
            "# branch.oid abc",
            "# branch.head main",
            // Staged modification, then modified again in the worktree.
            "1 MM N... 100644 100644 100644 aaa bbb src/app.ts",
        ]);
        let e = &parse(&data).unwrap().entries[0];
        assert_eq!(e.path, "src/app.ts");
        assert_eq!(e.index_status, FileStatus::Modified);
        assert_eq!(e.worktree_status, FileStatus::Modified);
        assert!(e.is_staged() && e.is_unstaged());
    }

    #[test]
    fn keeps_paths_that_contain_spaces() {
        let data = stream(&[
            "# branch.oid abc",
            "# branch.head main",
            "1 .M N... 100644 100644 100644 aaa bbb dossier ete/mon fichier.txt",
        ]);
        let e = &parse(&data).unwrap().entries[0];
        assert_eq!(e.path, "dossier ete/mon fichier.txt");
        assert_eq!(e.index_status, FileStatus::Unmodified);
    }

    #[test]
    fn takes_the_rename_source_from_the_following_record() {
        let data = stream(&[
            "# branch.oid abc",
            "# branch.head main",
            "2 R. N... 100644 100644 100644 aaa bbb R087 new name.ts",
            "old name.ts",
        ]);
        let e = &parse(&data).unwrap().entries[0];
        assert_eq!(e.path, "new name.ts");
        assert_eq!(e.orig_path.as_deref(), Some("old name.ts"));
        assert_eq!(e.index_status, FileStatus::Renamed);
        assert_eq!(e.rename_score, Some(87));
    }

    #[test]
    fn decodes_every_conflict_pair() {
        let cases = [
            ("DD", ConflictKind::BothDeleted),
            ("AU", ConflictKind::AddedByUs),
            ("UD", ConflictKind::DeletedByThem),
            ("UA", ConflictKind::AddedByThem),
            ("DU", ConflictKind::DeletedByUs),
            ("AA", ConflictKind::BothAdded),
            ("UU", ConflictKind::BothModified),
        ];
        for (pair, expected) in cases {
            let record =
                format!("u {pair} N... 100644 100644 100644 100644 h1 h2 h3 conflicted.txt");
            let data = stream(&["# branch.oid abc", "# branch.head main", &record]);
            let e = &parse(&data).unwrap().entries[0];
            assert_eq!(e.conflict, Some(expected), "pair {pair}");
            assert_eq!(e.index_status, FileStatus::Unmerged);
        }
    }

    #[test]
    fn marks_untracked_and_ignored() {
        let data = stream(&[
            "# branch.oid abc",
            "# branch.head main",
            "? new.txt",
            "! build/out.js",
        ]);
        let s = parse(&data).unwrap();
        assert_eq!(s.entries[0].worktree_status, FileStatus::Untracked);
        assert_eq!(s.entries[1].worktree_status, FileStatus::Ignored);
        assert!(!s.entries[0].is_staged());
    }

    #[test]
    fn flags_submodule_entries() {
        let data = stream(&[
            "# branch.oid abc",
            "# branch.head main",
            "1 .M SCM. 160000 160000 160000 aaa bbb vendor/lib",
        ]);
        assert!(parse(&data).unwrap().entries[0].is_submodule);
    }
}
