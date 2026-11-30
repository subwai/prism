import type { FolderRead } from '#photos/worker/indexer/index-run';
import { idsWithin, movedId } from '#photos/worker/library/entry-ids';
import type { FolderTimes, LastFolderRead } from '@prism/catalog';

/**
 * What the indexer knows of a folder this session:
 * - `to check`: the catalog may have it wrong, so a walk looks at its folder times, and reads it
 *   if they moved. A folder the catalog knows is here until a walk gets to it.
 * - `to read`: a walk reads it in full, as a full read does every folder, or as one the catalog
 *   kept no folder times of.
 * - `checked`: a look at its folder times found it as the catalog has it, so walks leave it
 *   alone. The window still reads it when it asks for it, as a file rewritten in place does
 *   not move its folder's times.
 * - `read`: read to the end this session. The watcher keeps it up to date after that.
 * - `failed`: its last read this session failed.
 */
export type FolderState =
  | { kind: 'to check' }
  | { kind: 'to read' }
  | { kind: 'checked'; checkedAt: CheckTime }
  | { kind: 'read' }
  | { kind: 'failed'; read: FolderRead };

/**
 * When a folder found unchanged counts as checked, which tells a view whether to look again:
 * - for a pass over every folder, when the pass ended, or `null` while it runs, as the pass is
 *   one look at the library however long it takes. Every folder the pass checks shares one, so
 *   the pass ending dates them all at once;
 * - for a view's own look, when that look was.
 */
export interface CheckTime {
  ms: number | null;
}

// Shared by every folder in them, as a library holds tens of thousands of folders.
export const TO_CHECK: FolderState = { kind: 'to check' };
export const TO_READ: FolderState = { kind: 'to read' };
const READ: FolderState = { kind: 'read' };

/** A folder the indexer knows of. */
interface KnownFolder {
  state: FolderState;
  /** Its folder times as its last complete read found them, or `null` if none did. */
  times: FolderTimes | null;
  /** When its last complete read began, or `null` if none did. */
  readMs: number | null;
}

/** Whether a folder in `state` was found unchanged by a look that counts from before `beforeMs`. */
export function wasCheckedBefore(state: FolderState | undefined, beforeMs: number): boolean {
  return state?.kind === 'checked' && state.checkedAt.ms !== null && state.checkedAt.ms < beforeMs;
}

/** Whether a folder in `state` is waiting for a walk to look at it. */
export function isDue(state?: FolderState): boolean {
  return state?.kind === 'to check' || state?.kind === 'to read';
}

/**
 * The state of each folder of the library, with what the catalog keeps of its last read, and
 * which reads are under way. One record per folder, never per photo: 43,000 folders take a few
 * megabytes.
 */
export class FolderStates {
  readonly #folders = new Map<string, KnownFolder>();
  /** Folders whose reads are under way. */
  readonly #reading = new Set<string>();
  /** Folders marked again while a read of them was under way. That read must not mark them read. */
  readonly #changedWhileReading = new Set<string>();

  /** Every folder known, in no set order. */
  ids(): IterableIterator<string> {
    return this.#folders.keys();
  }

  /** How many folders are known. */
  get size(): number {
    return this.#folders.size;
  }

  /**
   * Adds the folders of `listing`, the catalog's list of folders with their last reads, that are
   * not known yet, each in the state `stateFor` gives it. Returns the IDs added.
   */
  add(listing: LastFolderRead[], stateFor: (lastRead: LastFolderRead) => FolderState): string[] {
    const added: string[] = [];
    for (const lastRead of listing) {
      if (!this.#folders.has(lastRead.folderId)) {
        const { readMs, times } = lastRead;
        this.#folders.set(lastRead.folderId, { readMs, state: stateFor(lastRead), times });
        added.push(lastRead.folderId);
      }
    }
    return added;
  }

  /** Adds `folderId`, which a read found, as `to read` if it is not known yet. */
  addFound(folderId: string): boolean {
    if (this.#folders.has(folderId)) {
      return false;
    }
    this.#folders.set(folderId, { readMs: null, state: TO_READ, times: null });
    return true;
  }

  /** What is known of `folderId` this session, if anything. */
  stateOf(folderId: string): FolderState | undefined {
    return this.#folders.get(folderId)?.state;
  }

  /** The folder times the last complete read of `folderId` found, or `null`. */
  timesOf(folderId: string): FolderTimes | null {
    return this.#folders.get(folderId)?.times ?? null;
  }

  /** When the last complete read of `folderId` began, or `null`. */
  readMsOf(folderId: string): number | null {
    return this.#folders.get(folderId)?.readMs ?? null;
  }

  /** Whether `folderId` was read to the end this session. */
  isRead(folderId: string): boolean {
    return this.stateOf(folderId)?.kind === 'read';
  }

  /** The failed read of `folderId`, if its last read this session failed. */
  failureOf(folderId: string): FolderRead | undefined {
    const state = this.stateOf(folderId);
    return state?.kind === 'failed' ? state.read : undefined;
  }

  /**
   * Notes that a look at the folder times of `folderId` found it unchanged, counting from
   * `checkedAt`. Only a folder still waiting for that look, or not known yet, takes it: one marked
   * to read meanwhile stays so.
   */
  markChecked(folderId: string, checkedAt: CheckTime): void {
    const state = this.stateOf(folderId);
    if (state === undefined || state.kind === 'to check' || state.kind === 'checked') {
      this.#set(folderId, { checkedAt, kind: 'checked' });
    }
  }

  /** Notes that a read of `folderId` starts. */
  startRead(folderId: string): void {
    this.#reading.add(folderId);
    this.#changedWhileReading.delete(folderId);
  }

  /** Notes that the read of `folderId` is over, however it ended. */
  endRead(folderId: string): void {
    this.#reading.delete(folderId);
  }

  /**
   * Whether `folderId` was marked again while its read was under way. That read then misses what
   * changed, so it is not complete.
   */
  wasForgottenDuringRead(folderId: string): boolean {
    return this.#changedWhileReading.has(folderId);
  }

  /**
   * Notes that a read of `folderId` that began at `readMs` got to the end, and was not marked
   * again during it, finding `times`.
   */
  markRead(folderId: string, times: FolderTimes | null, readMs: number): void {
    this.#folders.set(folderId, { readMs, state: READ, times });
  }

  /** Notes that the read of `folderId` failed, which forgets its folder times. */
  markFailed(folderId: string, read: FolderRead): void {
    this.#folders.set(folderId, { readMs: null, state: { kind: 'failed', read }, times: null });
  }

  /**
   * Forgets that the last read of `folderId` failed, as after a read that did not fail. Returns
   * whether it had failed.
   */
  clearFailure(folderId: string): boolean {
    if (this.failureOf(folderId) === undefined) {
      return false;
    }
    this.#set(folderId, TO_CHECK);
    return true;
  }

  /**
   * Marks folders to be looked at again because they may have changed; every folder if none are
   * given. One already marked to read stays so, and one whose last read failed is read.
   */
  forget(folderIds?: Iterable<string>): void {
    for (const id of folderIds ? [...folderIds] : [...this.#folders.keys()]) {
      const kind = this.stateOf(id)?.kind;
      this.#mark(id, kind === 'to read' || kind === 'failed' ? TO_READ : TO_CHECK);
    }
  }

  /**
   * Marks folders to be read in full; every folder if none are given. A read under way of one
   * already marked so reads it in full, so it still counts.
   */
  markToRead(folderIds?: Iterable<string>): void {
    for (const id of folderIds ? [...folderIds] : [...this.#folders.keys()]) {
      if (this.stateOf(id)?.kind !== 'to read') {
        this.#mark(id, TO_READ);
      }
    }
  }

  /** Forgets `folderId` and every folder inside it, which went away with it or changed. */
  forgetInside(folderId: string): void {
    this.forget(idsWithin(folderId, this.#folders.keys()));
  }

  /**
   * Notes that the app moved `from` to `to` together with its rows. What was known inside it still
   * holds, under the new IDs. Reads under way wrote under the old IDs, so those folders are looked
   * at again.
   */
  moved(from: string, to: string): void {
    for (const id of idsWithin(from, this.#folders.keys())) {
      const folder = this.#folders.get(id);
      this.#folders.delete(id);
      // A failure belongs to the old path, so the moved folder is looked at afresh.
      if (folder && folder.state.kind !== 'failed' && !this.#reading.has(id)) {
        this.#folders.set(movedId(id, from, to), folder);
      } else {
        this.#folders.set(movedId(id, from, to), { readMs: null, state: TO_READ, times: null });
      }
    }
  }

  /** Puts `folderId` in `state`, noting a read under way of it as no longer complete. */
  #mark(folderId: string, state: FolderState) {
    this.#set(folderId, state);
    if (this.#reading.has(folderId)) {
      this.#changedWhileReading.add(folderId);
    }
  }

  #set(folderId: string, state: FolderState) {
    const folder = this.#folders.get(folderId);
    if (folder) {
      folder.state = state;
    } else {
      this.#folders.set(folderId, { readMs: null, state, times: null });
    }
  }
}
