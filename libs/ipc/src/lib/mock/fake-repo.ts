import type {
  ChangedFile,
  Commit,
  CommitDetail,
  FileStatus,
  LogPage,
  Ref,
  Remote,
  RepoInfo,
  RepoStatus,
  StashEntry,
  StatusEntry,
} from '../contracts/models';

/**
 * An in-memory repository used by the mock transport.
 *
 * It is deliberately opinionated: a staged file, an unstaged one, a rename, an
 * untracked file and a conflict, plus a history with a merge and an octopus,
 * so every branch of the UI has something to render without anyone cloning a
 * repository first.
 */
export class FakeRepo {
  readonly info: RepoInfo;
  private entries: StatusEntry[];
  private readonly commits: Commit[];

  constructor(path = 'C:/demo/sample-project') {
    const name = path.split('/').filter(Boolean).pop() ?? 'repository';
    this.commits = buildHistory();
    this.info = {
      id: path,
      path,
      name,
      gitDir: `${path}/.git`,
      commonDir: `${path}/.git`,
      isBare: false,
      isLinkedWorktree: false,
      head: { kind: 'branch', name: 'main', oid: this.commits[0]?.oid ?? '' },
    };
    this.entries = defaultEntries();
  }

  status(): RepoStatus {
    return {
      head: this.info.head,
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
      stashCount: this.stashes().length,
      entries: this.entries,
      operation: null,
    };
  }

  logPage(offset: number, limit: number): LogPage {
    const slice = this.commits.slice(offset, offset + limit);
    return {
      generation: 'mock-generation',
      offset,
      total: this.commits.length,
      commits: slice,
      hasMore: offset + slice.length < this.commits.length,
      stale: false,
    };
  }

  commitDetail(oid: string): CommitDetail {
    const commit = this.commits.find((c) => c.oid === oid) ?? this.commits[0];
    if (!commit) throw new Error(`unknown commit ${oid}`);
    return {
      commit,
      comparedTo: commit.parents[0] ?? null,
      files: this.commitFiles(oid),
    };
  }

  commitFiles(oid: string): ChangedFile[] {
    // Deterministic pseudo-content: the same commit always lists the same
    // files, which keeps the mock stable to look at.
    const seed = oid.charCodeAt(0) + oid.charCodeAt(1);
    const pool: ChangedFile[] = [
      file('src/app/app.ts', 'modified'),
      file('src/app/toolbar.ts', 'modified'),
      file('README.md', 'modified'),
      file('src/styles/tokens.scss', 'added'),
      file('src/legacy/old.ts', 'deleted'),
      { path: 'src/graph/lane-layout.ts', origPath: 'src/graph/layout.ts', change: 'renamed', renameScore: 92 },
    ];
    return pool.slice(0, 2 + (seed % 4));
  }

  refs(): Ref[] {
    const [head, , , topic, feature] = this.commits;
    return [
      branch('refs/heads/main', 'main', head?.oid ?? '', true, {
        fullName: 'refs/remotes/origin/main',
        remote: 'origin',
        ahead: 2,
        behind: 1,
        gone: false,
      }),
      branch('refs/heads/feature/graph', 'feature/graph', feature?.oid ?? '', false, null),
      branch('refs/heads/topic', 'topic', topic?.oid ?? '', false, null),
      {
        fullName: 'refs/remotes/origin/main',
        shortName: 'origin/main',
        kind: 'remoteBranch',
        oid: this.commits[2]?.oid ?? '',
        peeledOid: null,
        upstream: null,
        isHead: false,
        remote: 'origin',
        worktreePath: null,
        symrefTarget: null,
        committerTime: nowMinus(3600 * 30),
        subject: 'Merge topic into main',
      },
      {
        fullName: 'refs/tags/v1.2.0',
        shortName: 'v1.2.0',
        kind: 'tag',
        oid: this.commits[2]?.oid ?? '',
        peeledOid: null,
        upstream: null,
        isHead: false,
        remote: null,
        worktreePath: null,
        symrefTarget: null,
        committerTime: nowMinus(3600 * 30),
        subject: 'Release 1.2.0',
      },
    ];
  }

  remotes(): Remote[] {
    return [
      {
        name: 'origin',
        fetchUrl: 'https://example.invalid/demo/sample-project.git',
        pushUrl: null,
      },
    ];
  }

  stashes(): StashEntry[] {
    const base = this.commits[1]?.oid ?? '';
    return [
      {
        oid: 'stash0000000000000000000000000000000000001',
        index: 0,
        refName: 'stash@{0}',
        baseOid: base,
        message: 'work in progress on the toolbar',
        time: nowMinus(3600 * 5),
      },
    ];
  }

  /** Simulate an external edit, for exercising the refresh path. */
  touch(path: string): void {
    if (this.entries.some((e) => e.path === path)) return;
    this.entries = [...this.entries, entry(path, { worktreeStatus: 'modified' })];
  }
}

/**
 * A small history with the shapes that break naive graph layouts: a merge, a
 * branch that stays open, an octopus merge and a root commit.
 */
function buildHistory(): Commit[] {
  const c = (
    index: number,
    subject: string,
    parents: string[],
    hoursAgo: number,
    author = 'Dev Demo',
  ): Commit => ({
    oid: oidFor(index),
    parents,
    author: { name: author, email: 'dev@example.invalid', time: nowMinus(hoursAgo * 3600) },
    committer: { name: author, email: 'dev@example.invalid', time: nowMinus(hoursAgo * 3600) },
    subject,
    body: '',
    refs: [],
  });

  return [
    c(1, 'Draw lane connectors as per-row SVG', [oidFor(2)], 1),
    c(2, 'Add the commit graph store', [oidFor(3)], 4),
    c(3, 'Merge topic into main', [oidFor(4), oidFor(5)], 30),
    c(4, 'Tidy the toolbar spacing', [oidFor(6)], 34),
    c(5, 'Add the topic file', [oidFor(6)], 36, 'Other Dev'),
    c(6, 'Octopus: pull in both fixes', [oidFor(7), oidFor(8), oidFor(9)], 40),
    c(7, 'Fix the status parser', [oidFor(10)], 44),
    c(8, 'Fix the refs parser', [oidFor(10)], 46, 'Other Dev'),
    c(9, 'Fix the stash parser', [oidFor(10)], 47),
    c(10, 'Set up the workspace', [oidFor(11)], 60),
    c(11, 'Initial commit', [], 72),
  ];
}

function oidFor(index: number): string {
  return index.toString(16).padStart(2, '0').repeat(20);
}

function nowMinus(seconds: number): number {
  return Math.floor(Date.now() / 1000) - seconds;
}

function branch(
  fullName: string,
  shortName: string,
  oid: string,
  isHead: boolean,
  upstream: Ref['upstream'],
): Ref {
  return {
    fullName,
    shortName,
    kind: 'localBranch',
    oid,
    peeledOid: null,
    upstream,
    isHead,
    remote: null,
    worktreePath: null,
    symrefTarget: null,
    committerTime: nowMinus(3600),
    subject: '',
  };
}

function file(path: string, change: ChangedFile['change']): ChangedFile {
  return { path, origPath: null, change, renameScore: null };
}

function defaultEntries(): StatusEntry[] {
  return [
    entry('src/app/app.ts', { indexStatus: 'modified' }),
    entry('src/app/toolbar.ts', { indexStatus: 'modified', worktreeStatus: 'modified' }),
    entry('README.md', { worktreeStatus: 'modified' }),
    entry('src/styles/tokens.scss', { worktreeStatus: 'added', indexStatus: 'added' }),
    entry('src/app/graph/lane-layout.ts', {
      indexStatus: 'renamed',
      origPath: 'src/app/graph/layout.ts',
      renameScore: 92,
    }),
    entry('notes.txt', { worktreeStatus: 'untracked' }),
    entry('src/app/merge.ts', {
      indexStatus: 'unmerged',
      worktreeStatus: 'unmerged',
      conflict: 'bothModified',
    }),
  ];
}

function entry(path: string, over: Partial<StatusEntry> = {}): StatusEntry {
  const base: StatusEntry = {
    path,
    origPath: null,
    indexStatus: 'unmodified' as FileStatus,
    worktreeStatus: 'unmodified' as FileStatus,
    conflict: null,
    isSubmodule: false,
    renameScore: null,
  };
  return { ...base, ...over };
}
