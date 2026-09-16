import { Service, signal } from '@angular/core';
import type { ChangeKind } from '@gitide/ipc';

/** A refresh routine registered by a store. */
export type Refresher = () => Promise<void>;

interface Registration {
  readonly kinds: readonly ChangeKind[];
  readonly run: Refresher;
}

/** Wait this long after the last event before refreshing. */
const COALESCE_MS = 150;

/**
 * Turns a stream of `repo://changed` events into the smallest set of refreshes.
 *
 * Three things matter here. Events arrive in bursts, so they are coalesced.
 * Our own writes also trigger the watcher, so a refresh waits for in-flight
 * mutations to settle rather than reading a half-written index. And a refresh
 * that finishes after the user switched repository must not overwrite the new
 * one, which the generation counter prevents.
 */
@Service()
export class RefreshCoordinator {
  private registrations: Registration[] = [];
  private pending = new Set<ChangeKind>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightMutations = 0;
  private generation = 0;

  /** True while a coalesced refresh is running, for a subtle busy indicator. */
  readonly refreshing = signal(false);

  /** Register a refresher, returning a function that unregisters it. */
  register(kinds: readonly ChangeKind[], run: Refresher): () => void {
    const registration: Registration = { kinds, run };
    this.registrations = [...this.registrations, registration];
    return () => {
      this.registrations = this.registrations.filter((r) => r !== registration);
    };
  }

  /** Report a change, scheduling the refreshers that care about it. */
  request(kinds: readonly ChangeKind[]): void {
    for (const kind of kinds) this.pending.add(kind);
    this.schedule();
  }

  /** Refresh everything, ignoring which kinds changed. */
  requestAll(): void {
    this.request(['worktree', 'index', 'refs', 'head', 'operation']);
  }

  /**
   * Wrap a mutation so refreshes queue behind it. Without this, the watcher
   * fires mid-write and the UI reads a transient state.
   */
  async track<T>(action: Promise<T>): Promise<T> {
    this.inFlightMutations++;
    try {
      return await action;
    } finally {
      this.inFlightMutations--;
      if (this.inFlightMutations === 0 && this.pending.size > 0) {
        this.schedule();
      }
    }
  }

  /** Invalidate in-flight refreshes, when the open repository changes. */
  reset(): void {
    this.generation++;
    this.pending.clear();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.refreshing.set(false);
  }

  /** The current generation, for stores that guard their own async reads. */
  currentGeneration(): number {
    return this.generation;
  }

  isStale(generation: number): boolean {
    return generation !== this.generation;
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), COALESCE_MS);
  }

  private async flush(): Promise<void> {
    this.timer = null;
    if (this.inFlightMutations > 0 || this.pending.size === 0) return;

    const kinds = new Set(this.pending);
    this.pending.clear();
    const generation = this.generation;
    const due = this.registrations.filter((r) => r.kinds.some((k) => kinds.has(k)));
    if (due.length === 0) return;

    this.refreshing.set(true);
    try {
      // Refreshers are independent reads; running them together keeps the
      // whole refresh within one frame's worth of latency.
      await Promise.all(due.map((r) => r.run().catch(() => undefined)));
    } finally {
      if (!this.isStale(generation)) this.refreshing.set(false);
    }
  }
}
