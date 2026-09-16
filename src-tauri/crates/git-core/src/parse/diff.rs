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

/// One line of a hunk body, exactly as git wrote it.
///
/// The bytes are borrowed and undecoded. A patch built from them has to match
/// what git holds byte for byte, and a lossy decode would corrupt any file
/// that is not valid UTF-8.
#[derive(Debug, Clone)]
pub struct RawLine<'a> {
    /// Stable within a file, and the same id the UI selects by.
    pub id: u32,
    pub kind: LineKind,
    /// The content after the marker byte, with no line ending.
    pub bytes: &'a [u8],
    pub no_newline_at_eof: bool,
}

/// One hunk, with its header numbers read but its body left as bytes.
#[derive(Debug, Clone)]
pub struct RawHunk<'a> {
    pub id: u32,
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    pub section: String,
    pub lines: Vec<RawLine<'a>>,
}

/// A single-file diff split into its header and its hunks.
#[derive(Debug, Clone, Default)]
pub struct RawDiff<'a> {
    /// Everything before the first `@@`, kept verbatim. A patch built from
    /// this diff reuses it as it stands, which is what carries renames, new
    /// files, mode changes and quoted paths across without parsing any of it.
    pub header: Vec<&'a [u8]>,
    pub hunks: Vec<RawHunk<'a>>,
}

/// Walk a single-file diff without decoding anything.
///
/// The display parser and the patch builder both go through this, so the line
/// ids the UI selects by and the ids a patch is built from cannot drift apart.
pub fn parse_raw(stdout: &[u8]) -> RawDiff<'_> {
    let mut diff = RawDiff::default();
    let mut current: Option<RawHunk<'_>> = None;
    let mut next_line_id = 0u32;

    for raw in split_lines(stdout) {
        if raw.starts_with(b"@@") {
            if let Some(hunk) = current.take() {
                diff.hunks.push(hunk);
            }
            current = parse_hunk_header(raw, diff.hunks.len() as u32);
            continue;
        }

        let Some(hunk) = current.as_mut() else {
            // Only the run before the first hunk is a header. A malformed
            // `@@` later on leaves stray body lines, which belong nowhere.
            if diff.hunks.is_empty() {
                diff.header.push(raw);
            }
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

        hunk.lines.push(RawLine {
            id: next_line_id,
            kind,
            bytes: rest,
            no_newline_at_eof: false,
        });
        next_line_id += 1;
    }

    if let Some(hunk) = current.take() {
        diff.hunks.push(hunk);
    }
    diff
}

/// Parse the output of a single-file `git diff` into what the UI renders.
pub fn parse(stdout: &[u8], path: &str, orig_path: Option<&str>) -> Result<FileDiff> {
    let raw = parse_raw(stdout);

    let mut diff = FileDiff::placeholder(path.to_string(), DiffChange::Modified);
    diff.orig_path = orig_path.map(str::to_string);
    for line in &raw.header {
        read_header_line(line, &mut diff);
    }
    // A binary file has no hunks at all; anything that looked like one was
    // misread, so stop before showing it as content.
    if diff.is_binary {
        return Ok(diff);
    }

    for raw_hunk in &raw.hunks {
        let mut hunk = Hunk {
            id: raw_hunk.id,
            old_start: raw_hunk.old_start,
            old_count: raw_hunk.old_count,
            new_start: raw_hunk.new_start,
            new_count: raw_hunk.new_count,
            section: raw_hunk.section.clone(),
            lines: Vec::new(),
        };

        for raw_line in &raw_hunk.lines {
            let (old_line, new_line) = match raw_line.kind {
                LineKind::Context => (
                    Some(hunk.old_start + count_old(&hunk)),
                    Some(hunk.new_start + count_new(&hunk)),
                ),
                LineKind::Removed => (Some(hunk.old_start + count_old(&hunk)), None),
                LineKind::Added => (None, Some(hunk.new_start + count_new(&hunk))),
            };

            let (text, lossy) = decode(raw_line.bytes);
            if lossy {
                diff.text_encoding_lossy = true;
            }
            match raw_line.kind {
                LineKind::Added => diff.additions += 1,
                LineKind::Removed => diff.deletions += 1,
                LineKind::Context => {}
            }

            hunk.lines.push(DiffLine {
                id: raw_line.id,
                kind: raw_line.kind,
                text,
                old_line,
                new_line,
                no_newline_at_eof: raw_line.no_newline_at_eof,
            });
        }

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
fn parse_hunk_header(raw: &[u8], id: u32) -> Option<RawHunk<'_>> {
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

    Some(RawHunk {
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
/// The line ids match what `git diff` produces once the file has been marked
/// with `add -N`, which is what makes staging part of an untracked file work.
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
