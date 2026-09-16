/**
 * Types for the operations that change a repository: branches, network sync,
 * merge and rebase, stashes and conflicts.
 *
 * Kept apart from `models.ts`, which describes what a repository *is*; this
 * file describes what can be done to it.
 */

import type { HeadState, InProgressOperation } from './models';

// ----------------------------------------------------------------- branches

/** What to check out. */
export type CheckoutTarget =
  | { readonly kind: 'branch'; readonly name: string }
  /** A remote branch, which creates a local one tracking it. */
  | { readonly kind: 'remoteBranch'; readonly name: string }
  /** A commit or tag, which detaches HEAD. */
  | { readonly kind: 'detach'; readonly oid: string };

export interface CheckoutResult {
  readonly head: HeadState;
  /** True when local changes were stashed to make the switch possible. */
  readonly stashed: boolean;
}

/** How far a reset rewinds. `hard` destroys uncommitted work. */
export type ResetMode = 'soft' | 'mixed' | 'hard';

// --------------------------------------------------------------------- sync

export type PullMode = 'config' | 'merge' | 'rebase' | 'ffOnly';

export type RefUpdateFlag =
  | 'fastForward'
  | 'forced'
  | 'pruned'
  | 'tag'
  | 'new'
  | 'rejected'
  | 'upToDate';

export interface RefUpdate {
  readonly flag: RefUpdateFlag;
  readonly from: string | null;
  readonly to: string | null;
  readonly refName: string;
  readonly summary: string;
  readonly reason: string | null;
}

export interface SyncOutcome {
  readonly updates: readonly RefUpdate[];
  /** True when the operation stopped on conflicts rather than failing. */
  readonly conflicted: boolean;
  readonly message: string;
}

// ------------------------------------------------------------------ history

export type MergeMode = 'default' | 'noFf' | 'ffOnly' | 'squash';

export type OperationStatus = 'completed' | 'alreadyUpToDate' | 'conflicted' | 'aborted';

export interface OperationOutcome {
  readonly status: OperationStatus;
  readonly conflicted: readonly string[];
  readonly message: string;
  readonly operation: InProgressOperation | null;
}

export interface StashOutcome {
  readonly conflicted: readonly string[];
  readonly message: string;
}

// ---------------------------------------------------------------- conflicts

/** The three sides of a conflict plus the working copy. */
export interface ConflictVersions {
  readonly path: string;
  /** The common ancestor, absent when both sides added the file. */
  readonly base: string | null;
  readonly ours: string | null;
  readonly theirs: string | null;
  /** The working copy, which still carries the conflict markers. */
  readonly worktree: string | null;
  readonly isBinary: boolean;
  /** Resolved by the backend: these swap meaning during a rebase. */
  readonly oursLabel: string;
  readonly theirsLabel: string;
}

/** How to settle one conflicted path. */
export type Resolution =
  | { readonly kind: 'ours' }
  | { readonly kind: 'theirs' }
  /** Keep the exact text the user produced in the editor. */
  | { readonly kind: 'content'; readonly text: string }
  | { readonly kind: 'deleteFile' }
  /** Put the conflict markers back, undoing a resolution. */
  | { readonly kind: 'restore' };

// ------------------------------------------------------------------- events

export interface ProgressEvent {
  readonly operationId: string;
  readonly repoId: string;
  readonly phase: string;
  readonly percent: number | null;
  readonly current: number | null;
  readonly total: number | null;
  /** Weighted across phases, so the bar only moves forward. */
  readonly overall: number | null;
  readonly message: string | null;
}

export type OperationLifecycle = 'started' | 'finished' | 'failed' | 'cancelled';

export interface OperationEvent {
  readonly operationId: string;
  readonly repoId: string;
  readonly kind: string;
  readonly state: OperationLifecycle;
  readonly detail: string | null;
}
