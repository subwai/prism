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
  type SetAsideReason,
} from '@prism/sync';

// The checks before a note edits one value of one file or folder: that it is still the file the
// note saw, and that no later edit of the same value was applied first. They follow the merge
// rules in `@prism/sync`: a file changed by another Prism note merges by clock, one changed
// outside Prism sets the note aside, and the later of two edits of one value wins.
//
// A file that isn't at its path may have gone to Prism's Trash since the note was made. The edit is
// then made there, so Put Back brings the file back with it.

/** Whether to go ahead with an edit, or the outcome that ends the note's turn instead. */
export type EditCheck<Found> =
  | { kind: 'go-ahead'; found: Found }
  | { kind: 'stop'; outcome: EditOutcome };

/** The file a note edits, as it is now. */
export interface FileToEdit extends FileState {
  /** Where it is now: at the note's path, or, if it went there since, in Prism's Trash. */
  currentPath: string;
  isInTrash: boolean;
}

/** Checks a note that edits `value` of the file the note saw as `file`. */
export async function checkFileEdit(
  context: ApplyContext,
  edit: { note: Note; file: FileIdentity; value: string },
): Promise<EditCheck<FileToEdit>> {
  const { file, note, value } = edit;
  const located = await locateFile(context, file);
  if (located.kind === 'stop') {
    return located;
  }
  const { isInTrash } = located.found;
  const later = laterEditOf(context, { isInTrash, note, path: file.path, value });
  return later ? { kind: 'stop', outcome: later } : located;
}

/** Finds the file the note saw as `file`: at its path, or else in Prism's Trash. */
async function locateFile(
  context: ApplyContext,
  file: FileIdentity,
): Promise<EditCheck<FileToEdit>> {
  const { path } = file;
  const found = await context.library.look(path);
  if (found?.kind !== 'file') {
    return locateInTrash(context, file);
  }
  // A note cut off midway may have written its change already, which looks like an outside one.
  if (!isFileOfNote(context, file, found) && !context.wasInterrupted) {
    return stopFor('changed-outside', `“${path}” was changed outside Prism.`);
  }
  return { found: { ...found, currentPath: path, isInTrash: false }, kind: 'go-ahead' };
}

/**
 * Finds the file the note saw as `file` in Prism's Trash, which may hold several that were at that
 * path. Unlike outside the Trash, one that doesn't match is never taken for a write the host was
 * cut off in, as it may be another file.
 */
async function locateInTrash(
  context: ApplyContext,
  file: FileIdentity,
): Promise<EditCheck<FileToEdit>> {
  const { path } = file;
  const trashed = await context.library.filesInTrash(path);
  if (trashed.length === 0) {
    return stopFor('missing', `“${path}” isn’t there any more.`);
  }
  const [match, ...others] = trashed.filter((found) => isFileOfNote(context, file, found));
  if (!match) {
    return stopFor(
      'changed-outside',
      `“${path}” is in Prism’s Trash, but isn’t the same as when it was edited.`,
    );
  }
  if (others.length > 0) {
    return stopFor(
      'cannot-apply',
      `“${path}” is in Prism’s Trash more than once, and Prism can’t tell which one was edited.`,
    );
  }
  const { trashPath, ...state } = match;
  return { found: { ...state, currentPath: trashPath, isInTrash: true }, kind: 'go-ahead' };
}

/** Whether `found` is the file the note saw, unchanged since or changed only by other notes. */
function isFileOfNote({ db }: ApplyContext, saw: FileIdentity, found: FileState): boolean {
  const match = matchNoteToFile({
    current: { contentFingerprint: null, ...found },
    lastPrismWrite: findEditedFile(db, saw.path),
    saw,
  });
  return match.kind === 'matches' || match.kind === 'changed-by-prism';
}

function stopFor(reason: SetAsideReason, detail: string): { kind: 'stop'; outcome: EditOutcome } {
  return { kind: 'stop', outcome: setAside(reason, detail) };
}

/** Checks a note that edits `value` of the folder the note saw as `folder`. */
export async function checkFolderEdit(
  context: ApplyContext,
  edit: { note: Note; folder: FolderIdentity; value: string },
): Promise<EditCheck<null>> {
  const { folder, note, value } = edit;
  const found = await context.library.look(folder.path);
  if (found?.kind !== 'folder') {
    // Not looked for in the Trash: a note tells a folder only by its path, and the Trash has a folder
    // there too when only files inside it were trashed.
    return stopFor('missing', `“${folder.path}” isn’t there any more.`);
  }
  const later = laterEditOf(context, { isInTrash: false, note, path: folder.path, value });
  return later ? { kind: 'stop', outcome: later } : { found: null, kind: 'go-ahead' };
}

/** The outcome of a note that a later edit of the same value beat, or `null` if none did. */
function laterEditOf(
  { db }: ApplyContext,
  edit: { isInTrash: boolean; note: Note; path: string; value: string },
): EditOutcome | null {
  const { isInTrash, note, path, value } = edit;
  const decision = decideEdit({
    edit: { clock: note.clock, deviceId: note.deviceId },
    isInTrash,
    lastApplied: findLastEdit(db, { path, value }),
  });
  return decision.kind === 'superseded' ? superseded(decision.laterEdit.deviceId) : null;
}
