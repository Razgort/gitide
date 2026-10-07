/**
 * The command and event surface exposed by the Rust backend.
 *
 * Declaring it as a map rather than a set of loose functions means the
 * transport can be generic and still fully typed: `invoke('getStatus', ...)`
 * knows both its argument shape and its result.
 *
 * Command names are camelCase here and snake_case in Rust; Tauri converts
 * between them, so the names below match the Rust function names.
 */

import type {
  CheckoutResult,
  CheckoutTarget,
  ConflictVersions,
  MergeMode,
  OperationEvent,
  OperationOutcome,
  ProgressEvent,
  PullMode,
  ResetMode,
  Resolution,
  StashOutcome,
  SyncOutcome,
} from './operations';
import type {
  ChangedFile,
  DiffOptions,
  DiffTarget,
  FileDiff,
  CommitDetail,
  GitInfo,
  LogPage,
  RecentRepo,
  Ref,
  Remote,
  RepoChangedEvent,
  RepoInfo,
  RepoStatus,
  StashEntry,
} from './models';

/** No-argument commands still need an explicit empty shape. */
export type NoArgs = Record<string, never>;

export interface Commands {
  // Git binary
  check_git: { args: NoArgs; result: GitInfo };
  set_git_path: { args: { path: string | null }; result: GitInfo };

  // Repository lifecycle
  open_repo: { args: { path: string }; result: RepoInfo };
  close_repo: { args: { repoId: string }; result: null };
  get_repo_info: { args: { repoId: string }; result: RepoInfo };

  // Reads
  get_status: { args: { repoId: string }; result: RepoStatus };
  list_refs: { args: { repoId: string }; result: Ref[] };
  list_remotes: { args: { repoId: string }; result: Remote[] };
  list_stashes: { args: { repoId: string }; result: StashEntry[] };

  // History
  get_log_page: {
    args: {
      repoId: string;
      offset: number;
      limit: number;
      generation: string | null;
      /** Starting points to walk; empty or null means every ref. */
      refs: string[] | null;
    };
    result: LogPage;
  };
  get_commit: {
    args: { repoId: string; oid: string; parent: string | null };
    result: CommitDetail;
  };
  get_commit_files: {
    args: { repoId: string; oid: string; parent: string | null };
    result: ChangedFile[];
  };

  // Diff
  get_diff: {
    args: { repoId: string; target: DiffTarget; options: DiffOptions | null };
    result: FileDiff;
  };
  get_file_at: { args: { repoId: string; revision: string; path: string }; result: string };
  /** The working copy, which no revision can name. */
  get_worktree_file: { args: { repoId: string; path: string }; result: string };

  // Staging and committing
  /**
   * Stage only the given lines. The target and options have to be the ones
   * the diff on screen was read with: line ids only mean anything against
   * that exact diff, context lines included.
   */
  stage_lines: {
    args: {
      repoId: string;
      target: DiffTarget;
      options: DiffOptions | null;
      lines: number[];
    };
    result: null;
  };
  unstage_lines: {
    args: {
      repoId: string;
      target: DiffTarget;
      options: DiffOptions | null;
      lines: number[];
    };
    result: null;
  };
  discard_lines: {
    args: {
      repoId: string;
      target: DiffTarget;
      options: DiffOptions | null;
      lines: number[];
    };
    result: null;
  };
  stage_files: { args: { repoId: string; paths: string[] }; result: null };
  unstage_files: { args: { repoId: string; paths: string[] }; result: null };
  stage_all: { args: { repoId: string }; result: null };
  unstage_all: { args: { repoId: string }; result: null };
  discard_files: {
    args: { repoId: string; paths: string[]; untracked: string[] };
    result: null;
  };
  commit: {
    args: { repoId: string; message: string; amend: boolean; noVerify: boolean };
    result: string;
  };
  get_commit_template: { args: { repoId: string }; result: string | null };
  get_head_message: { args: { repoId: string }; result: string | null };

  // Branches, tags and remotes
  checkout: {
    args: { repoId: string; target: CheckoutTarget; stashDirty: boolean };
    result: CheckoutResult;
  };
  create_branch: {
    args: { repoId: string; name: string; startPoint: string | null; checkout: boolean };
    result: null;
  };
  delete_branch: { args: { repoId: string; name: string; force: boolean }; result: null };
  rename_branch: { args: { repoId: string; old: string; new: string }; result: null };
  set_upstream: {
    args: { repoId: string; branch: string; upstream: string | null };
    result: null;
  };
  create_tag: {
    args: { repoId: string; name: string; oid: string | null; message: string | null };
    result: null;
  };
  delete_tag: { args: { repoId: string; name: string }; result: null };
  reset: { args: { repoId: string; target: string; mode: ResetMode }; result: null };
  add_remote: { args: { repoId: string; name: string; url: string }; result: null };
  remove_remote: { args: { repoId: string; name: string }; result: null };
  rename_remote: { args: { repoId: string; old: string; new: string }; result: null };
  set_remote_url: {
    args: { repoId: string; name: string; url: string; push: boolean };
    result: null;
  };

  // Network
  fetch: {
    args: { repoId: string; operationId: string; remote: string | null; prune: boolean };
    result: SyncOutcome;
  };
  pull: {
    args: {
      repoId: string;
      operationId: string;
      remote: string | null;
      mode: PullMode;
      /** Set the working tree aside for the pull and put it back after. */
      autostash: boolean;
    };
    result: SyncOutcome;
  };
  push: {
    args: {
      repoId: string;
      operationId: string;
      remote: string;
      source: string;
      destination: string | null;
      setUpstream: boolean;
      forceWithLease: boolean;
      delete: boolean;
    };
    result: SyncOutcome;
  };
  cancel_operation: { args: { operationId: string }; result: boolean };

  // History
  merge: { args: { repoId: string; source: string; mode: MergeMode }; result: OperationOutcome };
  rebase: {
    args: { repoId: string; branch: string | null; onto: string };
    result: OperationOutcome;
  };
  cherry_pick: { args: { repoId: string; oids: string[] }; result: OperationOutcome };
  revert: {
    args: { repoId: string; oids: string[]; mainline: number | null };
    result: OperationOutcome;
  };
  continue_operation: { args: { repoId: string }; result: OperationOutcome };
  abort_operation: { args: { repoId: string }; result: OperationOutcome };
  skip_operation: { args: { repoId: string }; result: OperationOutcome };

  // Stash
  stash_push: {
    args: {
      repoId: string;
      message: string | null;
      includeUntracked: boolean;
      keepIndex: boolean;
      paths: string[] | null;
    };
    result: StashOutcome;
  };
  stash_apply: { args: { repoId: string; oid: string; pop: boolean }; result: StashOutcome };
  stash_drop: { args: { repoId: string; oid: string }; result: null };

  // Conflicts
  get_conflict_versions: { args: { repoId: string; path: string }; result: ConflictVersions };
  resolve_conflict: {
    args: { repoId: string; path: string; resolution: Resolution };
    result: null;
  };
  resolve_all_conflicts: { args: { repoId: string; resolution: Resolution }; result: string[] };

  // Recent repositories
  list_recent_repos: { args: NoArgs; result: RecentRepo[] };
  add_recent_repo: { args: { path: string; name: string }; result: RecentRepo[] };
  remove_recent_repo: { args: { path: string }; result: RecentRepo[] };
}

export type CommandName = keyof Commands;
export type CommandArgs<K extends CommandName> = Commands[K]['args'];
export type CommandResult<K extends CommandName> = Commands[K]['result'];

export interface Events {
  'repo://changed': RepoChangedEvent;
  'git://progress': ProgressEvent;
  'git://operation': OperationEvent;
}

export type EventName = keyof Events;
export type EventPayload<E extends EventName> = Events[E];
