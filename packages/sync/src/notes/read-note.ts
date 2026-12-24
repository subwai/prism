import { type Note, NoteSchema, READABLE_NOTE_FORMATS } from '#notes/note-schema';
import { readVersionedRecord } from '#protocol/read-versioned-record';

export type ReadNoteResult =
  | { kind: 'valid'; note: Note }
  /**
   * The note is in a format this build can't read. The reader stops reading that device's notes
   * here, and never skips it, applies part of it or trims it.
   */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' };

/** Checks a note's format version and then its fields. */
export function readNote(value: unknown): ReadNoteResult {
  const result = readVersionedRecord(value, {
    readableFormats: READABLE_NOTE_FORMATS,
    schema: NoteSchema,
  });
  return result.kind === 'valid' ? { kind: 'valid', note: result.value } : result;
}
