/**
 * The data model shared with the Rust backend.
 *
 * These types mirror the `serde` representation of `git_core::model`, which
 * serializes to camelCase. Enums that carry data are tagged with `kind`, so
 * they narrow with a plain `switch`.
 *
 * Keep this file in sync with `src-tauri/crates/git-core/src/model/`.
 */

// ---------------------------------------------------------------- repository

export interface RepoInfo {
  /** Canonical worktree path; the handle passed to every other command. */
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly isBare: boolean;
  readonly isLinkedWorktree: boolean;
  readonly head: HeadState;
}

/** Where HEAD points. `unborn` is a repository with no commit yet. */
export type HeadState =
  | { readonly kind: 'branch'; readonly name: string; readonly oid: string }
  | { readonly kind: 'detached'; readonly oid: string }
  | { readonly kind: 'unborn'; readonly name: string };

export interface Signature {
  readonly name: string;
  readonly email: string;
  /** Unix seconds. */
  readonly time: number;
}

export interface GitInfo {
  readonly path: string;
  readonly version: string;
}

export interface RecentRepo {
  readonly path: string;
  readonly name: string;
  readonly lastOpened: number;
}

// -------------------------------------------------------------------- status

export interface RepoStatus {
  readonly head: HeadState;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly stashCount: number;
  readonly entries: readonly StatusEntry[];
  readonly operation: InProgressOperation | null;
}

export interface StatusEntry {
  readonly path: string;
  /** Source path of a rename or copy. */
  readonly origPath: string | null;
  readonly indexStatus: FileStatus;
  readonly worktreeStatus: FileStatus;
  readonly conflict: ConflictKind | null;
  readonly isSubmodule: boolean;
  readonly renameScore: number | null;
}

export type FileStatus =
  | 'unmodified'
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typeChanged'
  | 'untracked'
  | 'ignored'
  | 'unmerged';

export type ConflictKind =
  | 'bothModified'
  | 'bothAdded'
  | 'bothDeleted'
  | 'addedByUs'
  | 'addedByThem'
  | 'deletedByUs'
  | 'deletedByThem';

// ---------------------------------------------------------------- operations

export interface ConflictedFile {
  readonly path: string;
  readonly kind: ConflictKind;
  readonly base: string | null;
  readonly ours: string | null;
  readonly theirs: string | null;
}

/**
 * A stopped multi-step operation. `oursLabel` and `theirsLabel` are resolved
 * by the backend because their meaning flips during a rebase.
 */
export type InProgressOperation =
  | {
      readonly kind: 'merge';
      readonly theirs: readonly string[];
      readonly message: string | null;
      readonly conflicted: readonly ConflictedFile[];
      readonly oursLabel: string;
      readonly theirsLabel: string;
    }
  | {
      readonly kind: 'rebase';
      readonly headName: string | null;
      readonly onto: string;
      readonly current: number;
      readonly total: number;
      readonly interactive: boolean;
      readonly stoppedOid: string | null;
      readonly conflicted: readonly ConflictedFile[];
      readonly oursLabel: string;
      readonly theirsLabel: string;
    }
  | {
      readonly kind: 'cherryPick';
      readonly oid: string;
      readonly conflicted: readonly ConflictedFile[];
      readonly oursLabel: string;
      readonly theirsLabel: string;
    }
  | {
      readonly kind: 'revert';
      readonly oid: string;
      readonly conflicted: readonly ConflictedFile[];
      readonly oursLabel: string;
      readonly theirsLabel: string;
    }
  | { readonly kind: 'bisect' };

// -------------------------------------------------------------------- events

/** What changed on disk, so the UI refreshes only what it must. */
export type ChangeKind = 'worktree' | 'index' | 'refs' | 'head' | 'operation';

export interface RepoChangedEvent {
  readonly repoId: string;
  readonly kinds: readonly ChangeKind[];
}

// -------------------------------------------------------------------- errors

/** Every failure the backend can report, narrowed on `kind`. */
export type GitErrorPayload =
  | { kind: 'gitNotFound'; searched: string[] }
  | { kind: 'gitTooOld'; found: string; required: string }
  | { kind: 'notARepository'; path: string }
  | { kind: 'repoNotOpen'; id: string }
  | { kind: 'commandFailed'; command: string; exitCode: number | null; stderr: string }
  | { kind: 'cancelled' }
  | { kind: 'timeout'; command: string; seconds: number }
  | { kind: 'parse'; context: string; detail: string }
  | { kind: 'io'; detail: string }
  | { kind: 'authFailed'; remote: string }
  | { kind: 'network'; detail: string }
  | { kind: 'indexLocked' }
  | { kind: 'conflicts'; files: string[] }
  | { kind: 'localChangesInTheWay' }
  | { kind: 'wouldOverwrite'; files: string[] }
  | { kind: 'notFullyMerged'; branch: string }
  | { kind: 'pushRejected'; reason: string }
  | { kind: 'nothingToCommit' }
  | { kind: 'operationInProgress'; operation: string }
  | { kind: 'unsupportedPath'; path: string }
  | { kind: 'fileTooLarge'; path: string; bytes: number }
  | { kind: 'fileLocked'; path: string }
  | { kind: 'branchExists'; name: string }
  | { kind: 'invalidRefName'; name: string }
  | { kind: 'patchDoesNotApply' };

export type GitErrorKind = GitErrorPayload['kind'];

// ------------------------------------------------------------------ history

export interface Commit {
  readonly oid: string;
  /** First parent first; more than one means a merge, none means a root. */
  readonly parents: readonly string[];
  readonly author: Signature;
  readonly committer: Signature;
  readonly subject: string;
  readonly body: string;
  readonly refs: readonly RefDecoration[];
}

export interface RefDecoration {
  readonly kind: RefKind;
  readonly name: string;
  readonly isHead: boolean;
}

export type RefKind = 'localBranch' | 'remoteBranch' | 'tag' | 'stash' | 'head';

/**
 * A page of the log. `generation` identifies the ref set it was computed from;
 * passing it back with the next page lets the backend detect that history
 * moved and answer `stale` instead of an inconsistent page.
 */
export interface LogPage {
  readonly generation: string;
  readonly offset: number;
  readonly total: number;
  readonly commits: readonly Commit[];
  readonly hasMore: boolean;
  readonly stale: boolean;
}

export interface CommitDetail {
  readonly commit: Commit;
  /** For a merge, the parent the file list was computed against. */
  readonly comparedTo: string | null;
  readonly files: readonly ChangedFile[];
}

export interface ChangedFile {
  readonly path: string;
  readonly origPath: string | null;
  readonly change: ChangeStatus;
  readonly renameScore: number | null;
}

export type ChangeStatus =
  | 'added'
  | 'copied'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'typeChanged'
  | 'unmerged'
  | 'unknown';

// --------------------------------------------------------------------- refs

export interface Ref {
  readonly fullName: string;
  readonly shortName: string;
  readonly kind: RefKind;
  readonly oid: string;
  /** For an annotated tag, the commit it ultimately points at. */
  readonly peeledOid: string | null;
  readonly upstream: Upstream | null;
  readonly isHead: boolean;
  readonly remote: string | null;
  /** Set when another worktree has this branch checked out. */
  readonly worktreePath: string | null;
  readonly symrefTarget: string | null;
  readonly committerTime: number;
  readonly subject: string;
}

export interface Upstream {
  readonly fullName: string;
  readonly remote: string;
  readonly ahead: number;
  readonly behind: number;
  readonly gone: boolean;
}

export interface Remote {
  readonly name: string;
  readonly fetchUrl: string;
  readonly pushUrl: string | null;
}

export interface StashEntry {
  readonly oid: string;
  readonly index: number;
  readonly refName: string;
  /** The commit the stash was taken from, where the graph hangs it. */
  readonly baseOid: string;
  readonly message: string;
  readonly time: number;
}

// --------------------------------------------------------------------- diff

/** What to diff. Each variant maps to a different pair of git revisions. */
export type DiffTarget =
  | { readonly kind: 'worktree'; readonly path: string; readonly origPath: string | null }
  | { readonly kind: 'index'; readonly path: string; readonly origPath: string | null }
  | {
      readonly kind: 'commit';
      readonly oid: string;
      readonly parent: string | null;
      readonly path: string;
      readonly origPath: string | null;
    }
  | { readonly kind: 'stash'; readonly oid: string; readonly path: string }
  | { readonly kind: 'untracked'; readonly path: string };

export interface DiffOptions {
  readonly context: number;
  readonly ignoreWhitespace: boolean;
  /** Load a file that exceeds the size guard anyway. */
  readonly forceLarge: boolean;
}

export interface FileDiff {
  readonly path: string;
  readonly origPath: string | null;
  readonly change: DiffChange;
  readonly oldMode: string | null;
  readonly newMode: string | null;
  readonly isBinary: boolean;
  readonly tooLarge: boolean;
  readonly sizeBytes: number;
  /**
   * The content was not valid UTF-8. Line-level staging is disabled for such
   * a file, because a patch built from lossy text would not match the bytes
   * git holds.
   */
  readonly textEncodingLossy: boolean;
  readonly hunks: readonly Hunk[];
  readonly additions: number;
  readonly deletions: number;
}

export type DiffChange =
  | 'added'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'copied'
  | 'typeChanged';

export interface Hunk {
  readonly id: number;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  /** What git prints after the `@@`, usually the enclosing function. */
  readonly section: string;
  readonly lines: readonly DiffLine[];
}

export interface DiffLine {
  /** Stable within a file, so a selection can be sent back to the backend. */
  readonly id: number;
  readonly kind: LineKind;
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly noNewlineAtEof: boolean;
}

export type LineKind = 'context' | 'added' | 'removed';
