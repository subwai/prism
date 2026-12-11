import { type Note, NoteSchema, READABLE_NOTE_FORMATS } from '#notes/note-schema';
import { PositiveInt } from '#protocol/primitives';
import { looseObject, safeParse } from 'valibot';

export type ReadNoteResult =
  | { kind: 'valid'; note: Note }
  /**
   * The note is in a format this build can't read. The reader stops reading that device's notes
   * here, and never skips it, applies part of it or trims it.
   */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' };

/** Only the version, read first so a newer note is reported as unknown rather than malformed. */
const FormatVersionSchema = looseObject({ formatVersion: PositiveInt });

/** Checks a note's format version and then its fields. */
export function readNote(value: unknown): ReadNoteResult {
  const version = safeParse(FormatVersionSchema, value);
  if (!version.success) {
    return { issues: version.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  const { formatVersion } = version.output;
  if (!READABLE_NOTE_FORMATS.includes(formatVersion)) {
    return { formatVersion, kind: 'unknown-version' };
  }

  const note = safeParse(NoteSchema, value);
  if (!note.success) {
    return { issues: note.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  return { kind: 'valid', note: note.output };
}
