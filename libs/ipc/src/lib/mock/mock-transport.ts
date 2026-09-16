import { Service } from '@angular/core';
import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  EventPayload,
} from '../contracts/commands';
import type { RecentRepo } from '../contracts/models';
import { GitError } from '../git-error';
import { IpcTransport, type Unlisten } from '../ipc-transport';
import { FakeRepo } from './fake-repo';

/**
 * A backend stand-in.
 *
 * Serves two purposes: `bun run start` works in a plain browser with no Rust
 * build, and unit tests get a transport they can drive. Tests use
 * [`MockTransport.failNext`] and [`MockTransport.emit`] to exercise the error
 * and refresh paths.
 */
@Service({ autoProvided: false })
export class MockTransport extends IpcTransport {
  /** Every call made, in order, for assertions in tests. */
  readonly calls: { command: CommandName; args: unknown }[] = [];

  private repos = new Map<string, FakeRepo>();
  private recent: RecentRepo[] = [];
  private listeners = new Map<string, Set<(payload: unknown) => void>>();
  private failures = new Map<CommandName, GitError>();
  /** Artificial latency, so optimistic UI and spinners are observable. */
  latencyMs = 0;

  async invoke<K extends CommandName>(
    command: K,
    args: CommandArgs<K>,
  ): Promise<CommandResult<K>> {
    this.calls.push({ command, args });

    const failure = this.failures.get(command);
    if (failure) {
      this.failures.delete(command);
      throw failure;
    }
    if (this.latencyMs > 0) {
      await new Promise((r) => setTimeout(r, this.latencyMs));
    }
    return this.handle(command, args);
  }

  async listen<E extends EventName>(
    event: E,
    handler: (payload: EventPayload<E>) => void,
  ): Promise<Unlisten> {
    const set = this.listeners.get(event) ?? new Set();
    const wrapped = handler as (payload: unknown) => void;
    set.add(wrapped);
    this.listeners.set(event, set);
    return () => set.delete(wrapped);
  }

  /** Push an event as the backend would. */
  emit<E extends EventName>(event: E, payload: EventPayload<E>): void {
    this.listeners.get(event)?.forEach((h) => h(payload));
  }

  /** Make the next call to `command` reject. */
  failNext(command: CommandName, error: GitError): void {
    this.failures.set(command, error);
  }

  private handle<K extends CommandName>(
    command: K,
    rawArgs: CommandArgs<K>,
  ): CommandResult<K> {
    const args = rawArgs as Record<string, unknown>;
    // The cast on each return is unavoidable: TypeScript cannot relate the
    // generic K to a specific branch of the switch.
    switch (command) {
      case 'check_git':
        return {
          path: 'C:/Program Files/Git/cmd/git.exe',
          version: '2.54.0.windows.1 (mock)',
        } as CommandResult<K>;

      case 'set_git_path':
        return this.handle('check_git' as K, {} as CommandArgs<K>);

      case 'open_repo': {
        const path = String(args['path'] ?? '').replace(/\\/g, '/');
        if (!path) throw new GitError({ kind: 'notARepository', path });
        const repo = new FakeRepo(path);
        this.repos.set(repo.info.id, repo);
        return repo.info as CommandResult<K>;
      }

      case 'close_repo':
        this.repos.delete(String(args['repoId']));
        return null as CommandResult<K>;

      case 'get_repo_info':
        return this.require(String(args['repoId'])).info as CommandResult<K>;

      case 'get_status':
        return this.require(String(args['repoId'])).status() as CommandResult<K>;

      case 'list_refs':
        return this.require(String(args['repoId'])).refs() as CommandResult<K>;

      case 'list_remotes':
        return this.require(String(args['repoId'])).remotes() as CommandResult<K>;

      case 'list_stashes':
        return this.require(String(args['repoId'])).stashes() as CommandResult<K>;

      case 'get_log_page':
        return this.require(String(args['repoId'])).logPage(
          Number(args['offset'] ?? 0),
          Number(args['limit'] ?? 500),
        ) as CommandResult<K>;

      case 'get_commit':
        return this.require(String(args['repoId'])).commitDetail(
          String(args['oid']),
        ) as CommandResult<K>;

      case 'get_commit_files':
        return this.require(String(args['repoId'])).commitFiles(
          String(args['oid']),
        ) as CommandResult<K>;

      case 'get_diff':
        return this.require(String(args['repoId'])).diff(
          args['target'] as never,
        ) as CommandResult<K>;

      case 'get_worktree_file':
      case 'get_file_at':
        return this.require(String(args['repoId'])).fileAt() as CommandResult<K>;

      case 'stage_lines':
      case 'unstage_lines':
      case 'discard_lines':
      case 'stage_files':
      case 'unstage_files':
      case 'stage_all':
      case 'unstage_all':
      case 'discard_files':
        // The fake repository does not model index transitions; the UI still
        // exercises its optimistic path and its refresh.
        return null as CommandResult<K>;

      case 'commit':
        return 'c0mm1700000000000000000000000000000000000' as CommandResult<K>;

      case 'get_commit_template':
      case 'get_head_message':
        return null as CommandResult<K>;

      case 'list_recent_repos':
        return [...this.recent] as CommandResult<K>;

      case 'add_recent_repo': {
        const path = String(args['path']);
        this.recent = [
          { path, name: String(args['name']), lastOpened: Math.floor(Date.now() / 1000) },
          ...this.recent.filter((r) => r.path !== path),
        ].slice(0, 20);
        return [...this.recent] as CommandResult<K>;
      }

      case 'remove_recent_repo':
        this.recent = this.recent.filter((r) => r.path !== String(args['path']));
        return [...this.recent] as CommandResult<K>;

      default:
        throw new GitError({
          kind: 'io',
          detail: `the mock backend does not implement ${String(command)}`,
        });
    }
  }

  private require(id: string): FakeRepo {
    const repo = this.repos.get(id);
    if (!repo) throw new GitError({ kind: 'repoNotOpen', id });
    return repo;
  }
}
