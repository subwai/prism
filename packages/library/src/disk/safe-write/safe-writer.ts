import { removeAsideFolderIfEmpty } from '#disk/safe-write/aside-folder';
import { readFreeBytes } from '#disk/safe-write/free-space';
import {
  changeThroughLockedFile,
  type InPlaceChange,
  type InPlaceOutcome,
  moveModifiedTimeForward,
  type OpenedFile,
} from '#disk/safe-write/in-place-change';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { toLibraryPath } from '#disk/safe-write/library-path';
import { recoverUnfinishedWrites, type RecoveryOutcome } from '#disk/safe-write/recovery';
import { type BusyRetries, retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { type NewFileSwap, swapInNewFile, type SwapOutcome } from '#disk/safe-write/swap-in-file';
import { openWithWriteLock } from '@prism/fs-native';
import { SteadyPace } from '@prism/shared';
import path from 'node:path';

// The one way Prism writes into an original photo or video: a change that keeps the file's length
// is written in place (`in-place-change.ts`), and one that alters it is written as a new copy and
// swapped in (`swap-in-file.ts`). Both record what they are about to do in the apply journal
// first, so a crash or power cut midway is finished or undone on the next start
// (`recovery.ts`). The share connection and Prism Host both write through it.
//
// Writes take turns at a steady pace, so a run of thousands, such as rating a whole folder, never
// floods the disk, and a write that needs room is refused while the disk is nearly full.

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

/** How a `SafeWriter` writes; every option but `root` and `openJournal` has a default. */
export interface SafeWriterOptions {
  /** The library's root folder. */
  root: string;
  /**
   * Opens the journal each write is recorded in before it starts, on a disk other than the
   * library's. Called at the first write, never sooner, as finding a library's journal may read
   * its ID file from a slow share, and called again only if it failed.
   */
  openJournal: () => Promise<ApplyJournal>;
  /**
   * Opens an existing journal for recovery without creating a new file when none exists yet.
   * Defaults to `openJournal` for callers that pass an already-created or in-memory journal.
   */
  openExistingJournal?: () => Promise<ApplyJournal | null>;
  /** How many writes may start each second. */
  writesPerSecond?: number;
  /** How many bytes a write that needs room must leave free on the disk. */
  minimumFreeBytes?: number;
  /** How to try again a write that finds its file busy. */
  busyRetries?: BusyRetries;
}

/**
 * The pace of writes. The library's disks are spinning disks, which manage about 100 to 150 small
 * reads or writes a second each; a rating in place costs 3 or 4 of them (find the XMP, write it,
 * update the file's times), and more on a parity pool, which reads a stripe to write a part of
 * it. 20 writes a second keeps a run of ratings to roughly one disk's worth, leaving the rest to
 * whoever is browsing, and rates 5,000 photos in a little over 4 minutes.
 */
const WRITES_PER_SECOND = 20;

/**
 * What a write that needs room must leave free: 1 GiB, so a run of new copies never takes the
 * last of a disk that the system, other apps and the share's other users still need. A copy of a
 * video can be several GB, which is added on top.
 */
export const MINIMUM_FREE_BYTES = 1024 ** 3;

/**
 * Tries for a busy file: 5 tries 50 ms apart wait out a host's narrow write lock, which lasts
 * about 10 ms, and a Mac's SMB client sending the writes it held in its cache.
 */
const BUSY_RETRIES: BusyRetries = { attempts: 5, delayMs: 50 };

/** Writes into the originals of one library; see the top of this file. */
export class SafeWriter {
  readonly #root: string;
  readonly #openJournal: () => Promise<ApplyJournal>;
  readonly #openExistingJournal: () => Promise<ApplyJournal | null>;
  /** The journal, once asked for. */
  #journal: Promise<ApplyJournal> | undefined;
  readonly #pace: SteadyPace;
  readonly #minimumFreeBytes: number;
  readonly #retries: BusyRetries;
  /** How many swaps are under way, so the aside folder is removed only once none uses it. */
  #swapsUnderWay = 0;

  constructor({
    root,
    openJournal,
    openExistingJournal = openJournal,
    writesPerSecond = WRITES_PER_SECOND,
    minimumFreeBytes = MINIMUM_FREE_BYTES,
    busyRetries = BUSY_RETRIES,
  }: SafeWriterOptions) {
    this.#root = root;
    this.#openJournal = openJournal;
    this.#openExistingJournal = openExistingJournal;
    this.#pace = new SteadyPace(writesPerSecond);
    this.#minimumFreeBytes = minimumFreeBytes;
    this.#retries = busyRetries;
  }

  /**
   * Opens `file` under the narrow write lock (allowing concurrent readers, blocking concurrent
   * writers), runs `write` through that handle, moves the modified time forward if `write` didn't
   * return `false` (no-op), and closes it. Used for video tag writes, which append a box at the
   * end of the file.
   */
  async withWriteLock(
    file: string,
    write: (opened: OpenedFile) => Promise<boolean | undefined>,
  ): Promise<{ kind: 'written' } | { kind: 'busy' }> {
    await this.#pace.waitForTurn();
    const opened = await retryWhileBusy(() => openWithWriteLock(file), this.#retries);
    if (opened.kind === 'busy') {
      return { kind: 'busy' };
    }
    const locked = opened.value;
    try {
      const before = await locked.stat();
      if ((await write({ file: locked, size: before.size })) !== false) {
        await moveModifiedTimeForward(locked, before);
      }
      return { kind: 'written' };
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
    // Opened before the file is, so the lock is held only for the write.
    const journal = await this.#openedJournal();
    const libraryPath = toLibraryPath(this.#root, change.file);
    const opened = await retryWhileBusy(() => openWithWriteLock(change.file), this.#retries);
    if (opened.kind === 'busy') {
      return { kind: 'busy' };
    }
    const locked = opened.value;
    try {
      return await changeThroughLockedFile({ change, journal, libraryPath, locked });
    } finally {
      await locked.close();
    }
  }

  /** Writes a new copy of the file and swaps it in, if the disk has room for the copy. */
  async swapInNewFile(swap: NewFileSwap): Promise<WriteResult> {
    await this.#pace.waitForTurn();
    const neededBytes = swap.expected.size + this.#minimumFreeBytes;
    const freeBytes = await readFreeBytes(path.dirname(swap.file));
    if (freeBytes < neededBytes) {
      return { freeBytes, kind: 'low-on-space', neededBytes };
    }
    this.#swapsUnderWay += 1;
    try {
      return await swapInNewFile({
        journal: await this.#openedJournal(),
        request: swap,
        retries: this.#retries,
        root: this.#root,
      });
    } finally {
      this.#swapsUnderWay -= 1;
      await this.#tidyAsideFolder();
    }
  }

  /**
   * Finishes or undoes the writes a crash or power cut left unfinished; see `recovery.ts`. If no
   * journal exists yet, or it holds no left-over records, returns at once without touching the
   * library. Pass `isLibraryReachable` so the share is checked only when records actually wait.
   */
  async recoverUnfinishedWrites(
    isLibraryReachable?: () => Promise<boolean>,
  ): Promise<RecoveryOutcome[]> {
    const journal = await this.#existingJournal();
    if (!journal || journal.leftOver().length === 0) {
      return [];
    }
    if (isLibraryReachable && !(await isLibraryReachable())) {
      return [];
    }
    const outcomes = await recoverUnfinishedWrites({
      journal,
      retries: this.#retries,
      root: this.#root,
    });
    await this.#tidyAsideFolder();
    return outcomes;
  }

  /** The journal if one is already open or exists on disk; `null` if none exists yet. */
  async #existingJournal(): Promise<ApplyJournal | null> {
    if (this.#journal) {
      return this.#journal;
    }
    const existing = await this.#openExistingJournal();
    if (existing) {
      this.#journal = Promise.resolve(existing);
    }
    return existing;
  }

  /** The journal, opened the first time it is asked for. */
  #openedJournal(): Promise<ApplyJournal> {
    this.#journal ??= this.#openJournal().catch((error: unknown) => {
      // Asked for again at the next write, as the share may only have been away.
      this.#journal = undefined;
      throw error;
    });
    return this.#journal;
  }

  /**
   * Removes the aside folder once no swap of this writer uses it. Only tidying: the writes are
   * done whether it goes or not, so a failure to remove it is not theirs to report.
   */
  async #tidyAsideFolder() {
    if (this.#swapsUnderWay === 0) {
      await removeAsideFolderIfEmpty(this.#root).catch(() => null);
    }
  }
}
