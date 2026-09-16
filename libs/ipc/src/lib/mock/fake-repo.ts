import type {
  ChangedFile,
  Commit,
  DiffTarget,
  FileDiff,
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

  diff(target: DiffTarget): FileDiff {
    const path = target.path;

    if (path.endsWith('.ico') || path.endsWith('.png')) {
      return { ...emptyDiff(path), isBinary: true, sizeBytes: 4096 };
    }

    // A small, realistic modification so the viewer has hunks, line numbers
    // and a section header to render.
    const hunks = [
      {
        id: 0,
        oldStart: 12,
        oldCount: 7,
        newStart: 12,
        newCount: 8,
        section: 'export class Example {',
        lines: [
          line(0, 'context', '  constructor(private readonly store: Store) {', 12, 12),
          line(1, 'context', '    this.load();', 13, 13),
          line(2, 'removed', '    this.legacyInit();', 14, null),
          line(3, 'added', '    this.init();', null, 14),
          line(4, 'added', '    this.warmCache();', null, 15),
          line(5, 'context', '  }', 15, 16),
          line(6, 'context', '', 16, 17),
          line(7, 'context', '  private load(): void {', 17, 18),
        ],
      },
      {
        id: 1,
        oldStart: 40,
        oldCount: 5,
        newStart: 41,
        newCount: 5,
        section: '  private render(): void {',
        lines: [
          line(8, 'context', '    const rows = this.store.rows();', 40, 41),
          line(9, 'removed', '    for (const row of rows) draw(row);', 41, null),
          line(10, 'added', '    for (const row of rows) this.draw(row);', null, 42),
          line(11, 'context', '  }', 42, 43),
          line(12, 'context', '}', 43, 44),
        ],
      },
    ];

    return {
      ...emptyDiff(path),
      hunks,
      additions: 3,
      deletions: 2,
      sizeBytes: 2048,
    };
  }

  fileAt(): string {
    return ['export class Example {', '  // mock content', '}', ''].join('\n');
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

function emptyDiff(path: string): FileDiff {
  return {
    path,
    origPath: null,
    change: 'modified',
    oldMode: null,
    newMode: null,
    isBinary: false,
    tooLarge: false,
    sizeBytes: 0,
    textEncodingLossy: false,
    hunks: [],
    additions: 0,
    deletions: 0,
  };
}

function line(
  id: number,
  kind: 'context' | 'added' | 'removed',
  text: string,
  oldLine: number | null,
  newLine: number | null,
) {
  return { id, kind, text, oldLine, newLine, noNewlineAtEof: false } as const;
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
