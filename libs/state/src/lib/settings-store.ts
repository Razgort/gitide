import { Service, effect, signal, untracked } from '@angular/core';

export type ThemeName = 'dark' | 'light';
export type DiffMode = 'unified' | 'split';

interface Settings {
  theme: ThemeName;
  diffMode: DiffMode;
  /** Sidebar and detail pane widths, in pixels. */
  sidebarWidth: number;
  detailWidth: number;
  showStashesInGraph: boolean;
  /** Unsent commit message, keyed by repository id. */
  commitDrafts: Record<string, string>;
}

const DEFAULTS: Settings = {
  theme: 'dark',
  diffMode: 'unified',
  sidebarWidth: 260,
  detailWidth: 400,
  showStashesInGraph: true,
  commitDrafts: {},
};

const STORAGE_KEY = 'gitide.settings';

/**
 * User preferences, persisted in `localStorage`.
 *
 * Everything here is a convenience rather than data: losing it costs the user
 * a pane width, not work. That is why a browser store is enough, and why every
 * read and write tolerates failure (private windows, cleared site data).
 *
 * Each preference is its own signal and the persisting effect only *reads*
 * them. It must never write a signal it also reads, which would re-trigger
 * itself forever.
 */
@Service()
export class SettingsStore {
  private readonly initial = load();

  readonly theme = signal<ThemeName>(this.initial.theme);
  readonly diffMode = signal<DiffMode>(this.initial.diffMode);
  readonly sidebarWidth = signal(this.initial.sidebarWidth);
  readonly detailWidth = signal(this.initial.detailWidth);
  readonly showStashesInGraph = signal(this.initial.showStashesInGraph);
  readonly commitDrafts = signal<Record<string, string>>(this.initial.commitDrafts);

  constructor() {
    effect(() => {
      save({
        theme: this.theme(),
        diffMode: this.diffMode(),
        sidebarWidth: this.sidebarWidth(),
        detailWidth: this.detailWidth(),
        showStashesInGraph: this.showStashesInGraph(),
        commitDrafts: this.commitDrafts(),
      });
    });

    effect(() => {
      const theme = this.theme();
      untracked(() => {
        if (typeof document !== 'undefined') {
          document.documentElement.dataset['theme'] = theme;
        }
      });
    });
  }

  toggleTheme(): void {
    this.theme.update((t) => (t === 'dark' ? 'light' : 'dark'));
  }

  commitDraft(repoId: string): string {
    return this.commitDrafts()[repoId] ?? '';
  }

  setCommitDraft(repoId: string, message: string): void {
    this.commitDrafts.update((drafts) => {
      const next = { ...drafts };
      if (message.trim() === '') {
        delete next[repoId];
      } else {
        next[repoId] = message;
      }
      return next;
    });
  }
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return { ...DEFAULTS, ...parsed, commitDrafts: parsed.commitDrafts ?? {} };
  } catch {
    // Private windows and blocked site data both land here.
    return { ...DEFAULTS };
  }
}

function save(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Persisting preferences is best effort by design.
  }
}
