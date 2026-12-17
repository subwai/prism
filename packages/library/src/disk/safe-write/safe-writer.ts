import { readFreeBytes } from '#disk/safe-write/free-space';
import {
  changeThroughLockedFile,
  type InPlaceChange,
  type InPlaceOutcome,
  moveModifiedTimeForward,
  type OpenedFile,
} from '#disk/safe-write/in-place-change';
import { type BusyRetries, retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { type NewFileSwap, swapInNewFile, type SwapOutcome } from '#disk/safe-write/swap-in-file';
import { openWithWriteLock } from '@prism/fs-native';
import { SteadyPace } from '@prism/shared';
import path from 'node:path';

// The one way Prism writes into an original photo or video: a change that keeps the file's length
// is written in place under the narrow write lock (`in-place-change.ts`), video tag writes run
// under the same lock (`withWriteLock`), and a photo rewrite writes a flushed temp copy and
// atomically renames it into place (`swap-in-file.ts`).
//
// Writes take turns at a steady pace, so a run of thousands, such as rating a whole folder, never
// floods the disk, and a rewrite is refused while the disk is nearly full.

/** How a write ended; see each kind. */
export type WriteResult =
  | InPlaceOutcome
  | SwapOutcome
  | {
      /** Another writer held the file for longer than the retries waited; nothing changed. */
      kind: 'busy';
    }
  | {
      /** The disk is too full for the write; nothing changed. */
      kind: 'low-on-space';
      /** What the disk has free. */
      freeBytes: number;
      /** What the write needed free: the new copy, plus the minimum kept free. */
      neededBytes: number;
    };

/** How a `SafeWriter` writes; every option has a default. */
export interface SafeWriterOptions {
  /** How many writes may start each second. */
  writesPerSecond?: number;
  /** How many bytes a write that needs room must leave free on the disk. */
  minimumFreeBytes?: number;
  /** How to try again a write that finds its file busy. */
  busyRetries?: BusyRetries;
}

/**
 * The pace of writes. 20 writes a second keeps a run of ratings to roughly one spinning disk's
 * worth, leaving the rest to whoever is browsing, and rates 5,000 photos in a little over 4 min.
 */
const WRITES_PER_SECOND = 20;

/** What a write that needs room must leave free: 1 GiB beyond the copy itself. */
export const MINIMUM_FREE_BYTES = 1024 ** 3;

/** Tries for a busy file: 5 tries 50 ms apart wait out a narrow write lock or SMB cache flush. */
const BUSY_RETRIES: BusyRetries = { attempts: 5, delayMs: 50 };

/** Writes into the originals of one library; see the top of this file. */
export class SafeWriter {
  readonly #pace: SteadyPace;
  readonly #minimumFreeBytes: number;
  readonly #retries: BusyRetries;

  constructor({
    writesPerSecond = WRITES_PER_SECOND,
    minimumFreeBytes = MINIMUM_FREE_BYTES,
    busyRetries = BUSY_RETRIES,
  }: SafeWriterOptions = {}) {
    this.#pace = new SteadyPace(writesPerSecond);
    this.#minimumFreeBytes = minimumFreeBytes;
    this.#retries = busyRetries;
  }

  /**
   * Opens `file` under the narrow write lock (allowing concurrent readers, blocking concurrent
   * writers), runs `write` through that handle, moves the modified time forward if `changed` is
   * true, and closes it. Used for video tag writes, which append a box at the end of the file.
   */
  async withWriteLock<Value>(
    file: string,
    write: (opened: OpenedFile) => Promise<{ changed: boolean; value: Value }>,
  ): Promise<{ kind: 'written'; value: Value } | { kind: 'busy' }> {
    await this.#pace.waitForTurn();
    const opened = await retryWhileBusy(() => openWithWriteLock(file), this.#retries);
    if (opened.kind === 'busy') {
      return { kind: 'busy' };
    }
    const locked = opened.value;
    try {
      const before = await locked.stat();
      const { changed, value } = await write({ file: locked, size: before.size });
      if (changed) {
        await moveModifiedTimeForward(locked, before);
      }
      return { kind: 'written', value };
    } finally {
      await locked.close();
    }
  }

  /**
   * Writes `change` where the file is, keeping its length, under the narrow write lock. Resolves
   * with `needs-new-file` if the change can't be made in place, having written nothing.
   */
  async changeInPlace(change: InPlaceChange): Promise<WriteResult> {
    await this.#pace.waitForTurn();
    const opened = await retryWhileBusy(() => openWithWriteLock(change.file), this.#retries);
    if (opened.kind === 'busy') {
      return { kind: 'busy' };
    }
    const locked = opened.value;
    try {
      return await changeThroughLockedFile({ change, locked });
    } finally {
      await locked.close();
    }
  }

  /** Writes a flushed new copy beside the file and atomically renames it into place. */
  async swapInNewFile(swap: NewFileSwap): Promise<WriteResult> {
    await this.#pace.waitForTurn();
    const neededBytes = swap.expected.size + this.#minimumFreeBytes;
    const freeBytes = await readFreeBytes(path.dirname(swap.file));
    if (freeBytes < neededBytes) {
      return { freeBytes, kind: 'low-on-space', neededBytes };
    }
    return swapInNewFile({ request: swap, retries: this.#retries });
  }
}
