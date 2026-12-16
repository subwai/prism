import type { HostDatabase } from '#database/open';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { NoteApplier } from '#notes/note-applier';
import { clockAheadBy } from '#notes/note-gates';
import { readStoredNote } from '#notes/read-stored-note';
import { HostWriting } from '#notes/writing/host-writing';
import { isRewrittenWholeInPlace, type ListedFileState } from '#notes/writing/whole-rewrite';
import { findNote, saveOwnerDecision } from '#repositories/notes';
import type { NoteDecisionRequest } from '@prism/sync';

/** How an owner's word on a held note went; see each kind. */
export type OwnerDecisionResult =
  | { kind: 'recorded' }
  /** The host holds no note with that op ID. */
  | { kind: 'not-found' }
  /** The note can't be given that answer; `reason` says why, in words. */
  | { kind: 'refused'; reason: string };

/**
 * What a primary host does with devices' notes: it applies them to its library, unless its
 * writing is paused. Only a primary has one, as no other host writes into its library.
 */
export class HostNotes {
  readonly writing: HostWriting;
  readonly applier: NoteApplier;
  readonly #db: HostDatabase;
  readonly #nowMs: () => number;
  readonly #closeApplyJournal: () => void;

  constructor(options: {
    db: HostDatabase;
    library: NotesLibrary;
    nowMs: () => number;
    /** Hears that applied notes left changes waiting for the operation log. */
    onChangesToLog: () => void;
    /** Closes the library's apply journal, which only the applier's writes open on a host. */
    closeApplyJournal: () => void;
  }) {
    const { closeApplyJournal, ...applying } = options;
    this.#db = options.db;
    this.#nowMs = options.nowMs;
    this.#closeApplyJournal = closeApplyJournal;
    this.writing = new HostWriting(options.db);
    this.applier = new NoteApplier({ ...applying, writing: this.writing });
  }

  /**
   * Pauses writing if a photo the watcher saw change was rewritten whole in place, by how the
   * catalog listed it before and after; see `whole-rewrite.ts`.
   */
  checkForWholeRewrites(photos: readonly ChangedPhoto[]): void {
    const seenAtMs = this.#nowMs();
    const rewritten = photos.find(({ before, after }) =>
      isRewrittenWholeInPlace({ after, before, seenAtMs }),
    );
    if (rewritten) {
      this.writing.pause({ nowMs: seenAtMs, path: rewritten.path });
    }
  }

  /**
   * Records an owner's word on a held note: apply it, or set it aside. A note whose clock is more
   * than a day ahead can only be set aside: applied, it would beat every later edit of the same
   * value until its time came.
   */
  decide(decision: NoteDecisionRequest): OwnerDecisionResult {
    const stored = findNote(this.#db, decision.opId);
    if (!stored) {
      return { kind: 'not-found' };
    }
    const isApplyingTooEarly =
      decision.decision === 'apply' && clockAheadBy(readStoredNote(stored), this.#nowMs()) !== null;
    if (isApplyingTooEarly) {
      const reason = 'Its clock is more than a day ahead, so it can only be set aside.';
      return { kind: 'refused', reason };
    }
    saveOwnerDecision(this.#db, decision);
    this.applier.wake();
    return { kind: 'recorded' };
  }

  /** Stops applying notes, once the one under way is done, and closes the apply journal. */
  async close(): Promise<void> {
    await this.applier.close();
    this.#closeApplyJournal();
  }
}

/** A photo the watcher saw change, as the catalog listed it before and after. */
export interface ChangedPhoto {
  path: string;
  before: ListedFileState;
  after: ListedFileState;
}
