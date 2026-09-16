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

  // Staging and committing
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
}

export type EventName = keyof Events;
export type EventPayload<E extends EventName> = Events[E];
