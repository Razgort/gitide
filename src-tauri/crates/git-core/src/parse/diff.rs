//! Parser for unified diff output.
//!
//! Only one file is parsed at a time: every diff in this app is fetched per
//! file, which avoids having to unquote paths out of `diff --git` headers and
//! keeps payloads small.
//!
//! Line numbers are tracked as the hunk is walked, because the UI needs them
//! in the gutter and the patch builder needs them to rewrite hunk headers.

use crate::error::Result;
use crate::model::{DiffChange, DiffLine, FileDiff, Hunk, LineKind};

/// Parse the output of a single-file `git diff`.
pub fn parse(stdout: &[u8], path: &str, orig_path: Option<&str>) -> Result<FileDiff> {
    let mut diff = FileDiff::placeholder(path.to_string(), DiffChange::Modified);
    diff.orig_path = orig_path.map(str::to_string);

    let mut lines = split_lines(stdout).into_iter().peekable();
    let mut next_line_id = 0u32;

    // Header, up to the first hunk.
    while let Some(raw) = lines.peek().copied() {
        if raw.starts_with(b"@@") {
            break;
        }
        lines.next();
        read_header_line(raw, &mut diff);
        // A binary file has no hunks at all; stop before misreading content.
        if diff.is_binary {
            return Ok(diff);
        }
    }

    // Hunks.
    let mut current: Option<Hunk> = None;
    for raw in lines {
        if raw.starts_with(b"@@") {
            if let Some(hunk) = current.take() {
                diff.hunks.push(hunk);
            }
            current = parse_hunk_header(raw, diff.hunks.len() as u32);
            continue;
        }

        let Some(hunk) = current.as_mut() else {
            // Text before the first hunk that was not a header line.
            continue;
        };

        // "\ No newline at end of file" belongs to the line before it.
        if raw.starts_with(b"\\") {
            if let Some(last) = hunk.lines.last_mut() {
                last.no_newline_at_eof = true;
            }
            continue;
        }

        let Some((&marker, rest)) = raw.split_first() else {
            // A truly empty line in the body is a context line whose content
            // is empty; git normally writes a single space, but be tolerant.
            continue;
        };

        let kind = match marker {
            b'+' => LineKind::Added,
            b'-' => LineKind::Removed,
            b' ' => LineKind::Context,
            // Anything else means the hunk ended (a trailing `diff --git` of
            // a second file, for instance).
            _ => continue,
        };

        let (old_line, new_line) = match kind {
            LineKind::Context => (
                Some(hunk.old_start + count_old(hunk)),
                Some(hunk.new_start + count_new(hunk)),
            ),
            LineKind::Removed => (Some(hunk.old_start + count_old(hunk)), None),
            LineKind::Added => (None, Some(hunk.new_start + count_new(hunk))),
        };

        let (text, lossy) = decode(rest);
        if lossy {
            diff.text_encoding_lossy = true;
        }
        match kind {
            LineKind::Added => diff.additions += 1,
            LineKind::Removed => diff.deletions += 1,
            LineKind::Context => {}
        }

        hunk.lines.push(DiffLine {
            id: next_line_id,
            kind,
            text,
            old_line,
            new_line,
            no_newline_at_eof: false,
        });
        next_line_id += 1;
    }

    if let Some(hunk) = current.take() {
        diff.hunks.push(hunk);
    }

    Ok(diff)
}

/// Lines counted so far on the old side of a hunk.
fn count_old(hunk: &Hunk) -> u32 {
    hunk.lines
        .iter()
        .filter(|l| l.kind != LineKind::Added)
        .count() as u32
}

/// Lines counted so far on the new side of a hunk.
fn count_new(hunk: &Hunk) -> u32 {
    hunk.lines
        .iter()
        .filter(|l| l.kind != LineKind::Removed)
        .count() as u32
}

fn read_header_line(raw: &[u8], diff: &mut FileDiff) {
    let text = String::from_utf8_lossy(raw);
    let line = text.as_ref();

    if line.starts_with("new file mode") {
        diff.change = DiffChange::Added;
        diff.new_mode = line.split_whitespace().last().map(str::to_string);
    } else if line.starts_with("deleted file mode") {
        diff.change = DiffChange::Deleted;
        diff.old_mode = line.split_whitespace().last().map(str::to_string);
    } else if let Some(mode) = line.strip_prefix("old mode ") {
        diff.old_mode = Some(mode.trim().to_string());
    } else if let Some(mode) = line.strip_prefix("new mode ") {
        diff.new_mode = Some(mode.trim().to_string());
    } else if line.starts_with("rename from ") {
        diff.change = DiffChange::Renamed;
    } else if line.starts_with("copy from ") {
        diff.change = DiffChange::Copied;
    } else if line.starts_with("Binary files ") || line.starts_with("GIT binary patch") {
        diff.is_binary = true;
    }
}

/// Parse `@@ -oldStart,oldCount +newStart,newCount @@ section`.
///
/// A missing count means one line, which is the shape git uses for a
/// single-line hunk.
fn parse_hunk_header(raw: &[u8], id: u32) -> Option<Hunk> {
    let text = String::from_utf8_lossy(raw);
    let rest = text.strip_prefix("@@ ")?;
    let close = rest.find(" @@")?;
    let ranges = &rest[..close];
    let section = rest[close + 3..].trim().to_string();

    let mut parts = ranges.split(' ');
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let (old_start, old_count) = parse_range(old)?;
    let (new_start, new_count) = parse_range(new)?;

    Some(Hunk {
        id,
        old_start,
        old_count,
        new_start,
        new_count,
        section,
        lines: Vec::new(),
    })
}

fn parse_range(value: &str) -> Option<(u32, u32)> {
    match value.split_once(',') {
        Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
        None => Some((value.parse().ok()?, 1)),
    }
}

/// Split on newlines, keeping content bytes and dropping the line ending.
///
/// Diff bodies can hold any bytes, so this works on the raw slice rather than
/// on a `String`. A CR is kept: it is part of the file's content when the file
/// uses CRLF, and dropping it would corrupt any patch built from these lines.
fn split_lines(input: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut start = 0;
    for (index, byte) in input.iter().enumerate() {
        if *byte == b'\n' {
            out.push(&input[start..index]);
            start = index + 1;
        }
    }
    if start < input.len() {
        out.push(&input[start..]);
    }
    out
}

/// Decode a line for display, reporting whether anything was replaced.
fn decode(bytes: &[u8]) -> (String, bool) {
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_string(), false),
        Err(_) => (String::from_utf8_lossy(bytes).into_owned(), true),
    }
}

/// Build a diff for an untracked file, which git will not diff on its own.
///
/// Reading the file directly avoids the `--no-index` special case and the
/// Windows null-device name, and gives the same shape as a real "added" diff.
pub fn synthesize_added(path: &str, content: &[u8]) -> FileDiff {
    let mut diff = FileDiff::placeholder(path.to_string(), DiffChange::Added);
    diff.size_bytes = content.len() as u64;

    if content.contains(&0) {
        // A NUL byte is what git itself uses to call a file binary.
        diff.is_binary = true;
        return diff;
    }

    let lines = split_lines(content);
    let ends_without_newline = !content.is_empty() && !content.ends_with(b"\n");

    let mut hunk = Hunk {
        id: 0,
        old_start: 0,
        old_count: 0,
        new_start: 1,
        new_count: lines.len() as u32,
        section: String::new(),
        lines: Vec::new(),
    };

    for (index, raw) in lines.iter().enumerate() {
        let (text, lossy) = decode(raw);
        if lossy {
            diff.text_encoding_lossy = true;
        }
        hunk.lines.push(DiffLine {
            id: index as u32,
            kind: LineKind::Added,
            text,
            old_line: None,
            new_line: Some(index as u32 + 1),
            no_newline_at_eof: ends_without_newline && index + 1 == lines.len(),
        });
    }

    diff.additions = hunk.lines.len() as u32;
    if !hunk.lines.is_empty() {
        diff.hunks.push(hunk);
    }
    diff
}
