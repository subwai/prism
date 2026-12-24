import type { HostDatabase } from '#database/open';
import type { NotesLibrary } from '#notes/applying/notes-library';
import { NoteApplier } from '#notes/note-applier';
import { clockAheadBy } from '#notes/note-gates';
import { readStoredNote } from '#notes/read-stored-note';
import { findNote, saveOwnerDecision } from '#repositories/notes';
import type { NoteDecisionRequest, NotesForOwnerResponse } from '@prism/sync';

/** How an owner's word on a held note went; see each kind. */
export type OwnerDecisionResult =
  | { kind: 'recorded' }
  /** The host holds no note with that op ID. */
  | { kind: 'not-found' }
  /** The note can't be given that answer; `reason` says why, in words. */
  | { kind: 'refused'; reason: string };

/**
 * What a primary host does with devices' notes: it applies them to its library. Only a primary has
 * one, as no other host writes into its library.
 */
export class HostNotes {
  readonly applier: NoteApplier;
  readonly #db: HostDatabase;
  readonly #nowMs: () => number;

  constructor(options: {
    db: HostDatabase;
    library: NotesLibrary;
    nowMs: () => number;
    /** Hears that applied notes left changes waiting for the operation log. */
    onChangesToLog: () => void;
    ownerConfirmationLimit?: number;
  }) {
    this.#db = options.db;
    this.#nowMs = options.nowMs;
    this.applier = new NoteApplier(options);
  }

  /** The notes that wait for an owner, and the devices whose edits failed. */
  get forOwner(): NotesForOwnerResponse {
    return {
      failedDevices: this.applier.failedDevices(),
      questions: this.applier.ownerQuestions(),
    };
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

  /** Stops applying notes once the one under way is done. */
  async close(): Promise<void> {
    await this.applier.close();
  }
}
