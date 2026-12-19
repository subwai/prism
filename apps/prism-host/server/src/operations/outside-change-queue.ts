import { type HostDatabase, runHostTransaction } from '#database/open';
import type { PendingChange } from '#operations/pending-change';
import { addChangesToLog } from '#operations/waiting-changes';

/**
 * How long a file or folder changed outside Prism must stay quiet before being queued for
 * hashing and logging, so a large video still being copied in isn't hashed or sent half-written.
 */
const DEFAULT_OUTSIDE_QUIET_TIME_MS = 10_000;

/**
 * Upper bound on paths held in memory during their quiet window. If a bulk drop exceeds this,
 * the oldest entries flush to `pending_operations` (keeping their `readyAtMs`) so memory stays
 * bounded regardless of library or drop size.
 */
const MAX_BUFFERED_CHANGES = 10_000;

/** The pending-change kinds that outside changes produce (each carries its own `path`). */
export type OutsidePendingChange = Extract<
  PendingChange,
  { kind: 'deleted' | 'file-added' | 'file-written' | 'folder-added' }
>;

/** How a new outside event combines with one already waiting in the quiet-time buffer. */
export type CoalescedChange =
  | { kind: 'drop' }
  | { change: OutsidePendingChange; kind: 'replace' }
  | { kind: 'flush-then-keep' };

/**
 * Merges two successive outside changes to the same path while the first is still inside its
 * quiet window:
 * - A growing file copy (`file-added` → `file-written`) stays one `file-added` at its latest size.
 * - A temp file created and removed inside the window (`file-added` → `deleted`) drops both.
 * - Repeated writes (`file-written` → `file-written`) keep the original `before` state.
 * - Save-via-replace (`deleted` file → `file-added`) becomes a single `file-written`.
 */
export function coalesceOutsideChange(
  existing: OutsidePendingChange,
  next: OutsidePendingChange,
): CoalescedChange {
  switch (existing.kind) {
    case 'file-added': {
      if (next.kind === 'deleted') {
        return { kind: 'drop' };
      }
      if (next.kind === 'file-written') {
        return {
          change: { file: next.after, kind: 'file-added', path: existing.path },
          kind: 'replace',
        };
      }
      if (next.kind === 'file-added') {
        return { change: next, kind: 'replace' };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'file-written': {
      if (next.kind === 'file-written') {
        return {
          change: {
            after: next.after,
            before: existing.before,
            kind: 'file-written',
            path: existing.path,
          },
          kind: 'replace',
        };
      }
      if (next.kind === 'file-added') {
        return {
          change: {
            after: next.file,
            before: existing.before,
            kind: 'file-written',
            path: existing.path,
          },
          kind: 'replace',
        };
      }
      if (next.kind === 'deleted') {
        return {
          change: {
            kind: 'deleted',
            path: existing.path,
            target: { file: existing.before, kind: 'file' },
          },
          kind: 'replace',
        };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'folder-added': {
      if (next.kind === 'deleted') {
        return { kind: 'drop' };
      }
      if (next.kind === 'folder-added') {
        return { change: existing, kind: 'replace' };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'deleted': {
      if (existing.target.kind === 'file' && next.kind === 'file-added') {
        return {
          change: {
            after: next.file,
            before: existing.target.file,
            kind: 'file-written',
            path: existing.path,
          },
          kind: 'replace',
        };
      }
      return { kind: 'flush-then-keep' };
    }
    default: {
      return existing satisfies never;
    }
  }
}

interface BufferedEntry {
  change: OutsidePendingChange;
  readyAtMs: number;
}

/** Options for creating an `OutsideChangeQueue`. */
export interface OutsideChangeQueueOptions {
  db: HostDatabase;
  maxBuffered?: number;
  nowMs: () => number;
  /** Called after one or more changes flush into `pending_operations`, to wake the logger. */
  onFlushed: () => void;
  quietTimeMs?: number;
}

/**
 * Buffers changes made outside Prism for `quietTimeMs` per path, coalescing bursts (such as a
 * large video being copied in or a temp file created and removed) before writing them into
 * `pending_operations` for the operation logger.
 */
export class OutsideChangeQueue {
  readonly #db: HostDatabase;
  readonly #maxBuffered: number;
  readonly #nowMs: () => number;
  readonly #onFlushed: () => void;
  readonly #quietTimeMs: number;
  readonly #buffered = new Map<string, BufferedEntry>();
  #timer: NodeJS.Timeout | null = null;
  #isClosed = false;

  constructor(options: OutsideChangeQueueOptions) {
    this.#db = options.db;
    this.#maxBuffered = options.maxBuffered ?? MAX_BUFFERED_CHANGES;
    this.#nowMs = options.nowMs;
    this.#onFlushed = options.onFlushed;
    this.#quietTimeMs = options.quietTimeMs ?? DEFAULT_OUTSIDE_QUIET_TIME_MS;
  }

  /** How many paths currently wait in the quiet-time buffer. */
  get bufferedCount(): number {
    return this.#buffered.size;
  }

  /** Records outside changes into the quiet-time buffer, coalescing repeated hits on one path. */
  record(changes: readonly OutsidePendingChange[]): void {
    if (this.#isClosed || changes.length === 0) {
      return;
    }
    const readyAtMs = this.#nowMs() + this.#quietTimeMs;
    const toFlushNow: BufferedEntry[] = [];

    for (const change of changes) {
      const existing = this.#buffered.get(change.path);
      if (!existing) {
        this.#buffered.set(change.path, { change, readyAtMs });
        continue;
      }
      // Delete before re-inserting so Map iteration order stays oldest-readyAtMs first.
      this.#buffered.delete(change.path);
      const merged = coalesceOutsideChange(existing.change, change);
      switch (merged.kind) {
        case 'drop': {
          break;
        }
        case 'replace': {
          this.#buffered.set(change.path, { change: merged.change, readyAtMs });
          break;
        }
        case 'flush-then-keep': {
          toFlushNow.push(existing);
          this.#buffered.set(change.path, { change, readyAtMs });
          break;
        }
        default: {
          merged satisfies never;
        }
      }
    }

    while (this.#buffered.size > this.#maxBuffered) {
      const oldest = this.#buffered.entries().next().value;
      if (!oldest) {
        break;
      }
      this.#buffered.delete(oldest[0]);
      toFlushNow.push(oldest[1]);
    }

    if (toFlushNow.length > 0) {
      this.#writeEntries(toFlushNow);
    }
    this.#scheduleNextFlush();
  }

  /** Flushes every buffered change whose quiet time has elapsed into `pending_operations`. */
  flushReady(): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const now = this.#nowMs();
    const ready: BufferedEntry[] = [];
    for (const [key, entry] of this.#buffered) {
      if (entry.readyAtMs <= now) {
        this.#buffered.delete(key);
        ready.push(entry);
      }
    }
    if (ready.length > 0) {
      this.#writeEntries(ready);
    }
    if (!this.#isClosed) {
      this.#scheduleNextFlush();
    }
  }

  /** Stops the timer and persists remaining buffered changes (keeping their `readyAtMs`). */
  close(): void {
    this.#isClosed = true;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#buffered.size === 0) {
      return;
    }
    const remaining = [...this.#buffered.values()];
    this.#buffered.clear();
    this.#writeEntries(remaining);
  }

  #writeEntries(entries: readonly BufferedEntry[]): void {
    runHostTransaction(this.#db, () => {
      for (const entry of entries) {
        addChangesToLog(this.#db, {
          changes: [entry.change],
          readyAtMs: entry.readyAtMs,
          source: 'outside',
        });
      }
    });
    this.#onFlushed();
  }

  #scheduleNextFlush(): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#buffered.size === 0) {
      return;
    }
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of this.#buffered.values()) {
      if (entry.readyAtMs < earliest) {
        earliest = entry.readyAtMs;
      }
    }
    const delayMs = Math.max(0, earliest - this.#nowMs());
    this.#timer = setTimeout(() => this.flushReady(), delayMs);
    this.#timer.unref();
  }
}
