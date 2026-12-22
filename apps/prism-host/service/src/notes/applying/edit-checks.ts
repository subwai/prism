import type { ApplyContext } from '#notes/applying/apply-context';
import { type EditOutcome, setAside, superseded } from '#notes/applying/edit-outcome';
import type { FileState } from '#notes/applying/notes-library';
import { findEditedFile } from '#repositories/edited-files';
import { findLastEdit } from '#repositories/last-edits';
import {
  decideEdit,
  type FileIdentity,
  type FolderIdentity,
  matchNoteToFile,
  type Note,
} from '@prism/sync';

// The checks before a note edits one value of one file or folder: that it is still the file the
// note saw, and that no later edit of the same value was applied first. They follow the merge
// rules in `@prism/sync`: a file changed by another Prism note merges by clock, one changed
// outside Prism sets the note aside, and the later of two edits of one value wins.

/** Whether to go ahead with an edit, or the outcome that ends the note's turn instead. */
export type EditCheck<Found> =
  | { kind: 'go-ahead'; found: Found }
  | { kind: 'stop'; outcome: EditOutcome };

/** Checks a note that edits `value` of the file the note saw as `file`. */
export async function checkFileEdit(
  context: ApplyContext,
  edit: { note: Note; file: FileIdentity; value: string },
): Promise<EditCheck<FileState>> {
  const { db, library, wasInterrupted } = context;
  const { file, note, value } = edit;
  const found = await library.look(file.path);
  if (found?.kind !== 'file') {
    return { kind: 'stop', outcome: setAside('missing', `“${file.path}” isn’t there any more.`) };
  }
  const match = matchNoteToFile({
    current: { contentFingerprint: null, ...found },
    lastPrismWrite: findEditedFile(db, file.path),
    saw: file,
  });
  // A note cut off midway may have written its change already, which looks like an outside one.
  if (match.kind === 'changed-outside' && !wasInterrupted) {
    return {
      kind: 'stop',
      outcome: setAside('changed-outside', `“${file.path}” was changed outside Prism.`),
    };
  }
  const later = laterEditOf(context, { note, path: file.path, value });
  return later ? { kind: 'stop', outcome: later } : { found, kind: 'go-ahead' };
}

/** Checks a note that edits `value` of the folder the note saw as `folder`. */
export async function checkFolderEdit(
  context: ApplyContext,
  edit: { note: Note; folder: FolderIdentity; value: string },
): Promise<EditCheck<null>> {
  const { folder, note, value } = edit;
  const found = await context.library.look(folder.path);
  if (found?.kind !== 'folder') {
    return { kind: 'stop', outcome: setAside('missing', `“${folder.path}” isn’t there any more.`) };
  }
  const later = laterEditOf(context, { note, path: folder.path, value });
  return later ? { kind: 'stop', outcome: later } : { found: null, kind: 'go-ahead' };
}

/** The outcome of a note that a later edit of the same value beat, or `null` if none did. */
function laterEditOf(
  { db }: ApplyContext,
  edit: { note: Note; path: string; value: string },
): EditOutcome | null {
  const { note, path, value } = edit;
  const decision = decideEdit({
    edit: { clock: note.clock, deviceId: note.deviceId },
    // A file or folder in the Trash isn't at its path, so the checks above set the note aside.
    isInTrash: false,
    lastApplied: findLastEdit(db, { path, value }),
  });
  return decision.kind === 'superseded' ? superseded(decision.laterEdit.deviceId) : null;
}
