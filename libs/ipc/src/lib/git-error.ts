import type { GitErrorKind, GitErrorPayload } from './contracts/models';

/**
 * A failure reported by the backend, carrying the structured payload so
 * callers can react to the specific cause rather than matching on a message.
 */
export class GitError extends Error {
  readonly payload: GitErrorPayload;

  constructor(payload: GitErrorPayload) {
    super(describe(payload));
    this.name = 'GitError';
    this.payload = payload;
  }

  get kind(): GitErrorKind {
    return this.payload.kind;
  }

  is<K extends GitErrorKind>(kind: K): this is GitError & {
    payload: Extract<GitErrorPayload, { kind: K }>;
  } {
    return this.payload.kind === kind;
  }

  /** Raw git output, when there is any worth showing in a details pane. */
  get detail(): string | null {
    const p = this.payload;
    if (p.kind === 'commandFailed') return p.stderr || null;
    if (p.kind === 'parse') return `${p.context}: ${p.detail}`;
    if (p.kind === 'io' || p.kind === 'network') return p.detail;
    if (p.kind === 'wouldOverwrite' || p.kind === 'conflicts') return p.files.join('\n');
    if (p.kind === 'gitNotFound') return p.searched.join('\n');
    return null;
  }

  /**
   * Turn anything thrown by the transport into a `GitError`.
   *
   * Tauri rejects with the serialized `Err` value, so a well-formed backend
   * error arrives as a plain object with a `kind`. Anything else (a transport
   * fault, a bug) is wrapped as an I/O error rather than lost.
   */
  static from(thrown: unknown): GitError {
    if (thrown instanceof GitError) return thrown;
    if (isPayload(thrown)) return new GitError(thrown);
    if (thrown instanceof Error) {
      return new GitError({ kind: 'io', detail: thrown.message });
    }
    return new GitError({ kind: 'io', detail: String(thrown) });
  }
}

function isPayload(value: unknown): value is GitErrorPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind: unknown }).kind === 'string'
  );
}

/** A short sentence for a toast title. Details go in `GitError.detail`. */
function describe(p: GitErrorPayload): string {
  switch (p.kind) {
    case 'gitNotFound':
      return 'Git was not found on this machine.';
    case 'gitTooOld':
      return `Git ${p.found} is too old; ${p.required} or newer is required.`;
    case 'notARepository':
      return `${p.path} is not a Git repository.`;
    case 'repoNotOpen':
      return 'That repository is no longer open.';
    case 'commandFailed':
      return `${p.command} failed.`;
    case 'cancelled':
      return 'The operation was cancelled.';
    case 'timeout':
      return `${p.command} timed out after ${p.seconds}s.`;
    case 'parse':
      return 'Git returned output that could not be read.';
    case 'io':
      return p.detail;
    case 'authFailed':
      return `Authentication failed for ${p.remote}.`;
    case 'network':
      return 'The remote could not be reached.';
    case 'indexLocked':
      return 'Another Git process is using this repository.';
    case 'conflicts':
      return `${p.files.length} file(s) are conflicted.`;
    case 'localChangesInTheWay':
      return 'The working tree has uncommitted changes in the way.';
    case 'wouldOverwrite':
      return `${p.files.length} local change(s) would be overwritten.`;
    case 'notFullyMerged':
      return `Branch ${p.branch} is not fully merged.`;
    case 'pushRejected':
      return 'The push was rejected.';
    case 'nothingToCommit':
      return 'There is nothing to commit.';
    case 'operationInProgress':
      return `A ${p.operation} is already in progress.`;
    case 'unsupportedPath':
      return `${p.path} cannot be staged line by line.`;
    case 'fileTooLarge':
      return `${p.path} is too large to display.`;
    case 'fileLocked':
      return `${p.path} is locked by another program.`;
    case 'branchExists':
      return `Branch ${p.name} already exists.`;
    case 'invalidRefName':
      return `${p.name} is not a valid name.`;
    case 'patchDoesNotApply':
      return 'The file changed on disk; refresh and try again.';
  }
}
