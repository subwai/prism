import type { StoredNote } from '#repositories/notes';
import { type Note, readNote } from '@prism/sync';

/**
 * The note a stored one holds. It was read and checked when it arrived, so a note that no longer
 * reads means a bug or a damaged database; it is thrown, and the applier holds its device.
 */
export function readStoredNote(stored: StoredNote): Note {
  const read = readNote(parseJson(stored.signedNote.noteJson));
  if (read.kind !== 'valid') {
    throw new Error(`The stored note ${stored.opId} no longer reads as a note.`);
  }
  return read.note;
}

/** Parses JSON text, returning `undefined` for text that isn't JSON, which then doesn't read. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
