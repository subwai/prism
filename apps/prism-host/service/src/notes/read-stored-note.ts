import type { StoredNote } from '#repositories/notes';
import { type HybridTime, type Note, parseJsonText, readNote } from '@prism/sync';

/**
 * The note a stored one holds, with the time its edit counts as made; see `timeOfEdit`. It was read
 * and checked when it arrived, so a note that no longer reads means a bug or a damaged database; it
 * is thrown, and the applier holds its device.
 */
export function readStoredNote(stored: StoredNote): Note {
  const read = readNote(parseJsonText(stored.signedNote.noteJson));
  if (read.kind !== 'valid') {
    throw new Error(`The stored note ${stored.opId} no longer reads as a note.`);
  }
  return { ...read.note, clock: timeOfEdit(read.note, stored.receivedAtMs) };
}

/**
 * When a note's edit counts as made: by its device's clock, but never later than the note arrived,
 * as no edit is made after that. So a device whose clock is ahead doesn't beat every later edit
 * until that time comes. Notes that arrived together keep their order by their numbers, which are
 * always higher than the counters of the device's earlier notes.
 */
function timeOfEdit(note: Note, receivedAtMs: number): HybridTime {
  return note.clock.wallTimeMs > receivedAtMs
    ? { counter: note.sequence, wallTimeMs: receivedAtMs }
    : note.clock;
}
