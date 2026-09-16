//! Staging, unstaging and discarding part of a file.
//!
//! The patch is cut from the bytes git itself produced, never from the file on
//! disk. Anything else would re-encode the content: a CRLF file, a file that
//! is not valid UTF-8, or a file with no trailing newline would each come back
//! subtly different and `git apply` would refuse it — or worse, accept it and
//! write the wrong bytes.
//!
//! The diff is re-run with the exact options the caller was shown, so the line
//! ids in the request address the same lines the user ticked. Context lines
//! carry ids too, so a different `-U` would renumber everything.
//!
//! Each function holds the write lock across both the re-read and the apply,
//! so nothing of ours can move the index in between.

use std::collections::BTreeSet;

use crate::error::{GitError, Result};
use crate::model::{DiffOptions, DiffTarget, LineKind};
use crate::parse::diff::{parse_raw, RawDiff, RawHunk, RawLine};
use crate::repo::Repository;

/// Which side of the change the file we apply to is holding.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Orientation {
    /// It holds the pre-image, so a change we keep moves it forward. Staging
    /// applies to the index, which is what the worktree diff starts from.
    Forward,
    /// It holds the post-image, so a change we keep is undone. Unstaging
    /// rolls the index back, discarding rolls the worktree back.
    Reverse,
}

/// Move the selected lines from the worktree into the index.
pub async fn stage_lines(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
    lines: &[u32],
) -> Result<()> {
    let _guard = repo.write_lock().await;
    let target = match target {
        DiffTarget::Worktree { .. } => target.clone(),
        // git will not diff a file it does not know about. Marking it
        // intent-to-add gives it an empty entry in the index, after which the
        // whole file reads as an ordinary addition — and the line ids of that
        // diff are the ones the UI was already shown.
        DiffTarget::Untracked { path } => {
            let spec = repo.write().args(["add", "-N"]).paths([path]);
            repo.runner().run(spec).await?.ok()?;
            DiffTarget::Worktree {
                path: path.clone(),
                orig_path: None,
            }
        }
        _ => return Err(unsupported(target, "staged from")),
    };

    let patch = build(repo, &target, options, lines, Orientation::Forward).await?;
    apply(repo, &patch, options, &["--cached"]).await
}

/// Take the selected lines back out of the index.
pub async fn unstage_lines(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
    lines: &[u32],
) -> Result<()> {
    if !matches!(target, DiffTarget::Index { .. }) {
        return Err(unsupported(target, "unstaged from"));
    }
    let _guard = repo.write_lock().await;
    let patch = build(repo, target, options, lines, Orientation::Reverse).await?;
    apply(repo, &patch, options, &["--cached", "--reverse"]).await
}

/// Throw the selected lines away, leaving the index alone.
pub async fn discard_lines(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
    lines: &[u32],
) -> Result<()> {
    // An untracked file has no committed or staged version to roll part of it
    // back to. Deleting the whole file is a different action, and the caller
    // already offers it.
    if !matches!(target, DiffTarget::Worktree { .. }) {
        return Err(unsupported(target, "discarded from"));
    }
    let _guard = repo.write_lock().await;
    let patch = build(repo, target, options, lines, Orientation::Reverse).await?;
    apply(repo, &patch, options, &["--reverse"]).await
}

fn unsupported(target: &DiffTarget, action: &str) -> GitError {
    GitError::UnsupportedPath {
        path: format!("{} cannot have lines {action} here", target.path()),
    }
}

/// Re-read the diff and cut the selected lines out of it.
async fn build(
    repo: &Repository,
    target: &DiffTarget,
    options: &DiffOptions,
    lines: &[u32],
    orientation: Orientation,
) -> Result<Vec<u8>> {
    let out = repo
        .run_read(crate::ops::diff::build_command(repo, target, options))
        .await?
        .ok()?;

    let raw = parse_raw(&out.stdout);
    let selected: BTreeSet<u32> = lines.iter().copied().collect();

    // Nothing left to apply means the diff moved under the selection: the
    // lines the user ticked are no longer the lines git is reporting.
    build_patch(&raw, &selected, orientation).ok_or(GitError::PatchDoesNotApply)
}

async fn apply(
    repo: &Repository,
    patch: &[u8],
    options: &DiffOptions,
    extra: &[&str],
) -> Result<()> {
    let mut args: Vec<String> = vec!["apply".into()];
    args.extend(extra.iter().map(|a| (*a).to_string()));
    args.push("--whitespace=nowarn".into());
    // The counts we write are computed, not copied; --recount makes git trust
    // the body over the header if the two ever disagree.
    args.push("--recount".into());
    // Without context, git refuses a patch it cannot place unambiguously.
    if options.context == 0 {
        args.push("--unidiff-zero".into());
    }
    args.push("-".into());

    let spec = repo.write().args(args).stdin(patch.to_vec());
    repo.runner().run(spec).await?.ok()?;
    Ok(())
}

/// One line of the patch we are about to write.
struct Emitted<'a> {
    marker: u8,
    /// The source line said the file ends here without a newline. Whether we
    /// write that down depends on where the line lands; see `emit_body`.
    no_newline: bool,
    bytes: &'a [u8],
}

impl Emitted<'_> {
    fn on_old_side(&self) -> bool {
        self.marker != b'+'
    }

    fn on_new_side(&self) -> bool {
        self.marker != b'-'
    }
}

/// Rewrite a diff keeping only the selected changes.
///
/// Returns `None` when no hunk survives, which means the selection addressed
/// nothing that is still in the diff.
fn build_patch(
    raw: &RawDiff<'_>,
    selected: &BTreeSet<u32>,
    orientation: Orientation,
) -> Option<Vec<u8>> {
    // Everything is laid out before anything is written, because the
    // "no newline at end of file" marker is only legal on the last line of
    // each side, and that is not known until the last hunk has been cut.
    let mut kept: Vec<(String, Vec<Emitted<'_>>)> = Vec::new();
    let mut drift: i64 = 0;

    for hunk in &raw.hunks {
        let body = transform(hunk, selected, orientation);
        if !body.iter().any(|line| line.marker != b' ') {
            continue;
        }

        let old_count = body.iter().filter(|l| l.on_old_side()).count() as u32;
        let new_count = body.iter().filter(|l| l.on_new_side()).count() as u32;

        // One side is untouched by the rewrite and keeps git's own numbers:
        // the pre-image side when applying forward, the post-image side when
        // applying in reverse. The other side is recomputed from the drift.
        let (old_start, new_start) = match orientation {
            Orientation::Forward => {
                let position = shift(first_line(hunk.old_start, hunk.old_count), drift);
                (hunk.old_start, range_start(position, new_count))
            }
            Orientation::Reverse => {
                let position = shift(first_line(hunk.new_start, hunk.new_count), -drift);
                (range_start(position, old_count), hunk.new_start)
            }
        };
        drift += i64::from(new_count) - i64::from(old_count);

        let mut header = format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@");
        if !hunk.section.is_empty() {
            header.push(' ');
            header.push_str(&hunk.section);
        }
        kept.push((header, body));
    }

    if kept.is_empty() {
        return None;
    }

    let mut out: Vec<u8> = Vec::new();
    write_header(
        &mut out,
        &raw.header,
        kept.iter()
            .any(|(_, body)| body.iter().any(Emitted::on_old_side)),
        kept.iter()
            .any(|(_, body)| body.iter().any(Emitted::on_new_side)),
    );
    let last = kept.len() - 1;
    for (index, (header, body)) in kept.iter().enumerate() {
        out.extend_from_slice(header.as_bytes());
        out.push(b'\n');
        emit_body(&mut out, body, index == last);
    }
    Some(out)
}

/// Write the file header, undoing a whole-file claim the selection broke.
///
/// Taking only part of a deletion leaves the file in place, and taking only
/// part of an addition back out leaves it behind, so `deleted file mode` and
/// `new file mode` stop being true and git rejects the patch outright. The
/// `/dev/null` side is rewritten from the other side's path rather than from
/// the `diff --git` line, which would mean unquoting a path git quoted.
fn write_header(out: &mut Vec<u8>, header: &[&[u8]], keeps_old: bool, keeps_new: bool) {
    let old_path = header
        .iter()
        .find_map(|l| l.strip_prefix(b"--- a/".as_slice()));
    let new_path = header
        .iter()
        .find_map(|l| l.strip_prefix(b"+++ b/".as_slice()));

    for line in header {
        if keeps_new && line.starts_with(b"deleted file mode") {
            continue;
        }
        if keeps_old && line.starts_with(b"new file mode") {
            continue;
        }
        if keeps_new && line.starts_with(b"+++ /dev/null") {
            if let Some(path) = old_path {
                out.extend_from_slice(b"+++ b/");
                out.extend_from_slice(path);
                out.push(b'\n');
                continue;
            }
        }
        if keeps_old && line.starts_with(b"--- /dev/null") {
            if let Some(path) = new_path {
                out.extend_from_slice(b"--- a/");
                out.extend_from_slice(path);
                out.push(b'\n');
                continue;
            }
        }
        out.extend_from_slice(line);
        out.push(b'\n');
    }
}

/// Write a hunk body, keeping the end-of-file marker only where it is legal.
///
/// The marker says "this side of the file stops here", so it belongs to the
/// last line of the old side and to the last line of the new side, and only in
/// the last hunk. A partial selection can leave a marked line in the middle,
/// and writing the marker there would describe a file that does not exist.
/// Dropping it instead makes `git apply` reject the patch, which is the
/// failure we want rather than a silently mangled file.
fn emit_body(out: &mut Vec<u8>, body: &[Emitted<'_>], is_last_hunk: bool) {
    let last_old = body.iter().rposition(Emitted::on_old_side);
    let last_new = body.iter().rposition(Emitted::on_new_side);

    for (index, line) in body.iter().enumerate() {
        out.push(line.marker);
        out.extend_from_slice(line.bytes);
        out.push(b'\n');

        let ends_a_side = Some(index) == last_old || Some(index) == last_new;
        if line.no_newline && is_last_hunk && ends_a_side {
            out.extend_from_slice(b"\\ No newline at end of file\n");
        }
    }
}

/// Cut one hunk down to the selected lines.
///
/// Removals and additions are paired off slot by slot rather than written as
/// two blocks. git coalesces adjacent edits into a single run of `-` followed
/// by a run of `+`, and taking only some of them out of that run would put the
/// survivors in the wrong order: keeping the second removal while taking the
/// first addition would land the untouched line before the new one. Pairing
/// them puts every survivor back where it belongs. Both orders describe the
/// same two sides, so git is equally happy with either.
fn transform<'a>(
    hunk: &RawHunk<'a>,
    selected: &BTreeSet<u32>,
    orientation: Orientation,
) -> Vec<Emitted<'a>> {
    let mut out = Vec::new();
    let lines = &hunk.lines;
    let mut index = 0;

    while index < lines.len() {
        if lines[index].kind == LineKind::Context {
            out.push(emit(&lines[index], b' '));
            index += 1;
            continue;
        }

        let removed_at = index;
        while index < lines.len() && lines[index].kind == LineKind::Removed {
            index += 1;
        }
        let removed = &lines[removed_at..index];

        let added_at = index;
        while index < lines.len() && lines[index].kind == LineKind::Added {
            index += 1;
        }
        let added = &lines[added_at..index];

        for slot in 0..removed.len().max(added.len()) {
            if let Some(line) = removed.get(slot) {
                // Applying forward, the file holds the pre-image: a removal we
                // are leaving behind has to stay put, as context. Applying in
                // reverse it is not in the file at all, so it goes.
                let marker = match (selected.contains(&line.id), orientation) {
                    (true, _) => Some(b'-'),
                    (false, Orientation::Forward) => Some(b' '),
                    (false, Orientation::Reverse) => None,
                };
                if let Some(marker) = marker {
                    out.push(emit(line, marker));
                }
            }
            if let Some(line) = added.get(slot) {
                // The mirror image: an addition we are leaving behind is not
                // in the pre-image, but it is in the post-image.
                let marker = match (selected.contains(&line.id), orientation) {
                    (true, _) => Some(b'+'),
                    (false, Orientation::Forward) => None,
                    (false, Orientation::Reverse) => Some(b' '),
                };
                if let Some(marker) = marker {
                    out.push(emit(line, marker));
                }
            }
        }
    }

    out
}

fn emit<'a>(line: &RawLine<'a>, marker: u8) -> Emitted<'a> {
    Emitted {
        marker,
        no_newline: line.no_newline_at_eof,
        bytes: line.bytes,
    }
}

/// The first line a range covers, as a plain 1-based number.
///
/// An empty range is written as the line *before* it, so `@@ -0,0` means "at
/// the very top". Undo that convention before doing arithmetic on it.
fn first_line(start: u32, count: u32) -> u32 {
    if count == 0 {
        start + 1
    } else {
        start
    }
}

/// Put the convention back: an empty range is written one line short.
fn range_start(position: u32, count: u32) -> u32 {
    if count == 0 {
        position.saturating_sub(1)
    } else {
        position
    }
}

fn shift(position: u32, by: i64) -> u32 {
    (i64::from(position) + by).max(1) as u32
}
