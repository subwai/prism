import type { FolderRead } from '#photos/worker/indexer/index-run';
import { idsWithin, movedId } from '#photos/worker/library/entry-ids';

/**
 * What the indexer knows of a folder this session. A folder it knows nothing of yet has no state.
 * - `checked`: a look at its folder times found it as the catalog has it, so walks leave it
 *   alone. The window still reads it when it asks for it, as a file rewritten in place does
 *   not move its folder's times.
 * - `read`: read to the end this session. The watcher keeps it up to date after that.
 * - `failed`: its last read this session failed.
 */
export type FolderState =
  | { kind: 'checked'; checkedMs: number }
  | { kind: 'read' }
  | { kind: 'failed'; read: FolderRead };

const READ: FolderState = { kind: 'read' };

/**
 * The state of each folder the indexer has looked at this session, and which reads are under way.
 * A folder that changes is forgotten, so the next walk or request looks at it again.
 */
export class FolderStates {
  readonly #states = new Map<string, FolderState>();
  /** Folders whose reads are under way. */
  readonly #reading = new Set<string>();
  /** Folders forgotten while a read of them was under way. That read must not mark them read. */
  readonly #forgottenWhileReading = new Set<string>();

  /** What is known of `folderId` this session, if anything. */
  stateOf(folderId: string): FolderState | undefined {
    return this.#states.get(folderId);
  }

  /** Whether `folderId` was read to the end this session. */
  isRead(folderId: string): boolean {
    return this.#states.get(folderId)?.kind === 'read';
  }

  /** The failed read of `folderId`, if its last read this session failed. */
  failureOf(folderId: string): FolderRead | undefined {
    const state = this.#states.get(folderId);
    return state?.kind === 'failed' ? state.read : undefined;
  }

  /** Notes that a look at the folder times of `folderId` at `nowMs` found it unchanged. */
  markChecked(folderId: string, nowMs: number): void {
    if (!this.isRead(folderId)) {
      this.#states.set(folderId, { checkedMs: nowMs, kind: 'checked' });
    }
  }

  /** Notes that a read of `folderId` starts. */
  startRead(folderId: string): void {
    this.#reading.add(folderId);
    this.#forgottenWhileReading.delete(folderId);
  }

  /** Notes that the read of `folderId` is over, however it ended. */
  endRead(folderId: string): void {
    this.#reading.delete(folderId);
  }

  /**
   * Whether `folderId` was forgotten while its read was under way. That read then misses what
   * changed, so it is not complete.
   */
  wasForgottenDuringRead(folderId: string): boolean {
    return this.#forgottenWhileReading.has(folderId);
  }

  /** Notes that a read of `folderId` got to the end, and was not forgotten during it. */
  markRead(folderId: string): void {
    this.#states.set(folderId, READ);
  }

  /** Notes that the read of `folderId` failed. */
  markFailed(folderId: string, read: FolderRead): void {
    this.#states.set(folderId, { kind: 'failed', read });
  }

  /**
   * Forgets that the last read of `folderId` failed, as after a read that did not fail. Returns
   * whether it had failed.
   */
  clearFailure(folderId: string): boolean {
    if (this.failureOf(folderId) === undefined) {
      return false;
    }
    this.#states.delete(folderId);
    return true;
  }

  /** Marks folders to be looked at again because they changed; every folder if none are given. */
  forget(folderIds?: Iterable<string>): void {
    for (const id of folderIds ? [...folderIds] : this.#known()) {
      this.#states.delete(id);
      if (this.#reading.has(id)) {
        this.#forgottenWhileReading.add(id);
      }
    }
  }

  /** Forgets `folderId` and every folder inside it, which went away with it. */
  forgetInside(folderId: string): void {
    this.forget(idsWithin(folderId, this.#known()));
  }

  /**
   * Notes that the app moved `from` to `to` together with its rows. What was known inside it still
   * holds, under the new IDs. Reads under way wrote under the old IDs, so those folders are left
   * to the next read.
   */
  moved(from: string, to: string): void {
    // A failure belongs to the old path, so the moved folder is looked at afresh.
    const kept = [...this.#states].filter(
      ([id, state]) => state.kind !== 'failed' && idsWithin(from, [id]).length > 0,
    );
    this.forgetInside(from);
    for (const [id, state] of kept) {
      this.#states.set(movedId(id, from, to), state);
    }
  }

  /** Every folder with a state or a read under way. */
  #known() {
    return [...this.#states.keys(), ...this.#reading];
  }
}
