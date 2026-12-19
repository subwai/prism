import type { HostDatabase } from '#database/open';
import type { EditRecords } from '#notes/applying/edit-outcome';
import { moveEditedFiles, saveEditedFile } from '#repositories/edited-files';
import { moveLastEdits, saveLastEdit } from '#repositories/last-edits';
import type { Note } from '@prism/sync';

/**
 * Keeps what the merge rules need of an applied note: the clocks of the values it set, at their
 * paths after any move it made, and how it left the file it wrote.
 */
export function keepEditRecords(db: HostDatabase, note: Note, records: EditRecords): void {
  if (records.moved) {
    moveLastEdits(db, records.moved);
    moveEditedFiles(db, records.moved);
  }
  const stamp = { clock: note.clock, deviceId: note.deviceId };
  for (const edited of records.editedValues) {
    saveLastEdit(db, edited, stamp);
  }
  if (records.writtenFile) {
    const { path, ...state } = records.writtenFile;
    saveEditedFile(db, path, { ...state, opId: note.opId });
  }
}
