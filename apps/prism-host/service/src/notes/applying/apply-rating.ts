import type { ApplyContext } from '#notes/applying/apply-context';
import { checkFileEdit, checkFolderEdit } from '#notes/applying/edit-checks';
import { applied, type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { writeOf } from '#notes/applying/file-changes';
import type { SidecarWrite } from '#notes/applying/notes-library';
import { isRaw } from '@prism/shared';
import type { Note, NoteEdit, OperationChange } from '@prism/sync';

type RateFile = Extract<NoteEdit, { kind: 'rate-file' }>;
type RateFolder = Extract<NoteEdit, { kind: 'rate-folder' }>;

/**
 * Writes a note's rating into its photo or video, in place where the file has room, or into the
 * sidecar of a RAW photo. What is kept of the edit stays at the file's own path even if it is in the
 * Trash, for when it is put back.
 */
export async function applyFileRating(
  context: ApplyContext,
  note: Note,
  edit: RateFile,
): Promise<EditOutcome> {
  const { path } = edit.file;
  const check = await checkFileEdit(context, { file: edit.file, note, value: 'rating' });
  if (check.kind === 'stop') {
    return check.outcome;
  }
  const { currentPath, isInTrash } = check.found;
  if (isInTrash && isRaw(currentPath)) {
    return setAside(
      'cannot-apply',
      `“${path}” is in Prism’s Trash, where a RAW photo can’t be rated. Put it back first.`,
    );
  }
  const { changedRanges, sidecar } = await context.library.rate(currentPath, edit.rating);
  const after = await context.library.look(currentPath);
  return applied({
    editedValues: [{ path, value: 'rating' }],
    fileChanges: [
      ...writeOf({ after, before: check.found, changedRanges, path: currentPath }),
      ...(sidecar ? sidecarChanges(sidecar) : []),
    ],
    writtenFile: after?.kind === 'file' ? { path, ...after } : null,
  });
}

/** A sidecar the rating made or changed, as the operation log takes it, so mirrors fetch it. */
function sidecarChanges({ after, before, path }: SidecarWrite): OperationChange[] {
  return before
    ? writeOf({ after: { kind: 'file', ...after }, before, changedRanges: null, path })
    : [{ file: after, kind: 'add-file', path }];
}

/** Keeps a note's rating of a folder, which the catalog holds. */
export async function applyFolderRating(
  context: ApplyContext,
  note: Note,
  edit: RateFolder,
): Promise<EditOutcome> {
  const { path } = edit.folder;
  if (path === '.') {
    return setAside('cannot-apply', 'The library’s own folder can’t be rated.');
  }
  const check = await checkFolderEdit(context, { folder: edit.folder, note, value: 'rating' });
  if (check.kind === 'stop') {
    return check.outcome;
  }
  await context.library.rate(path, edit.rating);
  return applied({ editedValues: [{ path, value: 'rating' }] });
}
