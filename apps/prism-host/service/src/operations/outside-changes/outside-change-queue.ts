import { type HostDatabase, runHostTransaction } from '#database/open';
import { logChanges } from '#operations/operation-log';
import {
  coalesceOutsideChange,
  type OutsideChange,
} from '#operations/outside-changes/coalesce-outside-change';
import { idsAbove } from '@prism/shared';
import type { OperationChange } from '@prism/sync';

/**
 * How long a file or folder changed outside Prism must stay quiet before it is logged, so mirrors
 * aren't sent a large video that is still being copied in.
 */
const DEFAULT_OUTSIDE_QUIET_TIME_MS = 10_000;

/**
 * Upper bound on paths held in memory during their quiet window. If a bulk drop exceeds this, the
 * oldest are logged early so memory stays bounded regardless of library or drop size. One that
 * changes again after that is logged again.
 */
const MAX_BUFFERED_CHANGES = 10_000;

/** Every library path `change` is about. */
function pathsOf(change: OperationChange): string[] {
  switch (change.kind) {
    case 'add-file':
    case 'add-folder':
    case 'change-file':
    case 'delete': {
      return [change.path];
    }
    case 'move': {
      return [change.fromPath, change.toPath];
    }
    case 'trash': {
      return [change.fromPath, change.trashPath];
    }
    case 'put-back': {
      return [change.trashPath, change.toPath];
    }
    default: {
      return change satisfies never;
    }
  }
}

interface BufferedEntry {
  change: OutsideChange;
  readyAtMs: number;
}

/** Options for creating an `OutsideChangeQueue`. */
export interface OutsideChangeQueueOptions {
  db: HostDatabase;
  /** This host's public-key fingerprint; see `logChanges`. */
  hostKey: string;
  maxBuffered?: number;
  nowMs: () => number;
  quietTimeMs?: number;
}

/**
 * Buffers changes made outside Prism for `quietTimeMs` per path, coalescing bursts (such as a
 * large video being copied in or a temp file created and removed) before writing them into
 * the operation log.
 */
export class OutsideChangeQueue {
  readonly #db: HostDatabase;
  readonly #hostKey: string;
  readonly #maxBuffered: number;
  readonly #nowMs: () => number;
  readonly #quietTimeMs: number;
  readonly #buffered = new Map<string, BufferedEntry>();
  #timer: NodeJS.Timeout | null = null;
  #isClosed = false;

  constructor(options: OutsideChangeQueueOptions) {
    this.#db = options.db;
    this.#hostKey = options.hostKey;
    this.#maxBuffered = options.maxBuffered ?? MAX_BUFFERED_CHANGES;
    this.#nowMs = options.nowMs;
    this.#quietTimeMs = options.quietTimeMs ?? DEFAULT_OUTSIDE_QUIET_TIME_MS;
  }

  /** How many paths currently wait in the quiet-time buffer. */
  get bufferedCount(): number {
    return this.#buffered.size;
  }

  /** Records outside changes into the quiet-time buffer, coalescing repeated hits on one path. */
  record(changes: readonly OutsideChange[]): void {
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

    this.#writeEntries(toFlushNow);
    this.#scheduleNextFlush();
  }

  /**
   * Logs the buffered changes in the same places as `changes`, which Prism is about to log: at the
   * same path, in a folder above it, or inside it. The log then says things in the order they
   * happened. Otherwise a mirror would hear of a file's new rating first, and after it of the file
   * being added without one.
   */
  logTouchedBy(changes: readonly OperationChange[]): void {
    if (this.#buffered.size === 0 || changes.length === 0) {
      return;
    }
    const paths = new Set(changes.flatMap((change) => pathsOf(change)));
    const foldersAbove = new Set([...paths].flatMap((path) => idsAbove(path)));
    const touched = [...this.#buffered].filter(
      ([path]) =>
        paths.has(path) || foldersAbove.has(path) || idsAbove(path).some((id) => paths.has(id)),
    );
    for (const [path] of touched) {
      this.#buffered.delete(path);
    }
    this.#writeEntries(touched.map(([, entry]) => entry));
  }

  /** Logs every buffered change whose quiet time has elapsed. */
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
    this.#writeEntries(ready);
    if (!this.#isClosed) {
      this.#scheduleNextFlush();
    }
  }

  /** Stops the timer and logs the changes still waiting, as nothing would remember them. */
  close(): void {
    this.#isClosed = true;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const remaining = [...this.#buffered.values()];
    this.#buffered.clear();
    this.#writeEntries(remaining);
  }

  #writeEntries(entries: readonly BufferedEntry[]): void {
    if (entries.length === 0) {
      return;
    }
    runHostTransaction(this.#db, () => {
      logChanges(this.#db, {
        changes: entries.map(({ change }) => change),
        hostKey: this.#hostKey,
        nowMs: this.#nowMs(),
        source: 'outside',
      });
    });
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
