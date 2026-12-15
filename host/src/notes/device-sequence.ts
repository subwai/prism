import { type HostDatabase, runHostTransaction } from '#database/open';
import { findLastAppliedSequence, saveLastAppliedSequence } from '#repositories/note-devices';
import {
  deleteNote,
  findDeviceNote,
  findLowestDeviceSequence,
  insertNote,
  type NoteToKeep,
  type StoredNote,
} from '#repositories/notes';
import { checkNoteSequence, type NoteWait } from '@prism/sync';

// Each device numbers its notes 1, 2, 3… with no gaps, and the host applies them only in that
// unbroken run: a note waits until every earlier one from its device has been applied, and a note
// sent again counts once. This module keeps the run; it knows nothing of what notes say.

/** How keeping a received note went; see each kind. */
export type ReceivedNote =
  /** Kept: it is applied in its turn. */
  | 'kept'
  /** Kept before, or applied already: a note sent again, which counts once. */
  | 'already-kept'
  /** Another note from the same device has its number: the device was probably copied. */
  | 'sequence-taken';

/** Keeps a received note for its turn, unless it was kept or applied before. */
export function keepReceivedNote(db: HostDatabase, note: NoteToKeep): ReceivedNote {
  return runHostTransaction(db, () => {
    const lastAppliedSequence = findLastAppliedSequence(db, note.deviceId);
    const check = checkNoteSequence({ lastAppliedSequence, sequence: note.sequence });
    if (check.kind === 'already-applied') {
      return 'already-kept';
    }
    return insertNote(db, note);
  });
}

/** A device's next note to apply, or why there is none; see each kind. */
export type NextNote =
  | { kind: 'next'; note: StoredNote }
  /** Every note the host holds from the device is applied. */
  | { kind: 'nothing-waiting' }
  /** The host holds later notes, but not the next one: they wait for it. */
  | { kind: 'waiting-for-earlier'; missingFrom: number };

/** The device's next note in its run, if the host holds it. */
export function findNextNote(db: HostDatabase, deviceId: string): NextNote {
  const missingFrom = findLastAppliedSequence(db, deviceId) + 1;
  const note = findDeviceNote(db, { deviceId, sequence: missingFrom });
  if (note) {
    return { kind: 'next', note };
  }
  return findLowestDeviceSequence(db, deviceId) === null
    ? { kind: 'nothing-waiting' }
    : { kind: 'waiting-for-earlier', missingFrom };
}

/** What a device's next note waits for, as the host API says it, when no turn has held it. */
export function waitOfNextNote(next: NextNote): NoteWait {
  switch (next.kind) {
    case 'next': {
      return { kind: 'in-turn' };
    }
    case 'nothing-waiting': {
      return { kind: 'nothing-waiting' };
    }
    case 'waiting-for-earlier': {
      return { kind: 'waiting-for-earlier', missingFrom: next.missingFrom };
    }
    default: {
      return next satisfies never;
    }
  }
}

/**
 * Ends a note's turn: the device's run moves past it, and the note is deleted. Run it in the
 * transaction that records the note's result, so the two never part.
 */
export function finishNoteTurn(db: HostDatabase, note: StoredNote): void {
  saveLastAppliedSequence(db, { deviceId: note.deviceId, sequence: note.sequence });
  deleteNote(db, note.opId);
}
