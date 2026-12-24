import type { ApplyContext } from '#notes/applying/apply-context';
import { checkFileEdit, checkFolderEdit } from '#notes/applying/edit-checks';
import { applied, type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { targetOf } from '#notes/applying/file-changes';
import type { PendingTarget } from '#operations/pending-change';
import { joinEntryId, placeOf } from '@prism/shared';
import { chooseFreeName, normalizeLibraryPath, type Note, type NoteEdit } from '@prism/sync';

type RenameFile = Extract<NoteEdit, { kind: 'rename-file' }>;
type RenameFolder = Extract<NoteEdit, { kind: 'rename-folder' }>;

/** Renames a note's file in its folder, to a free name like the one asked for. */
export async function applyFileRename(
  context: ApplyContext,
  note: Note,
  edit: RenameFile,
): Promise<EditOutcome> {
  const { path } = edit.file;
  const renamedBefore =
    context.wasInterrupted && (await findRenameDone(context, path, edit.newName));
  if (renamedBefore) {
    return renamedBefore;
  }
  const check = await checkFileEdit(context, { file: edit.file, note, value: 'name' });
  if (check.kind === 'stop') {
    return check.outcome;
  }
  if (check.found.isInTrash) {
    // Put Back goes by the names the Trash recorded, so a new name there would be lost.
    return setAside(
      'cannot-apply',
      `“${path}” is in Prism’s Trash. Put it back first, then rename it.`,
    );
  }
  return renameToFreeName(context, { desiredName: edit.newName, path });
}

/**
 * Renames a note's folder in its parent, to a free name like the one asked for. Everything inside
 * moves with it, and so do the edits kept of it.
 */
export async function applyFolderRename(
  context: ApplyContext,
  note: Note,
  edit: RenameFolder,
): Promise<EditOutcome> {
  const { path } = edit.folder;
  const renamedBefore =
    context.wasInterrupted && (await findRenameDone(context, path, edit.newName));
  if (renamedBefore) {
    return renamedBefore;
  }
  const check = await checkFolderEdit(context, { folder: edit.folder, note, value: 'name' });
  if (check.kind === 'stop') {
    return check.outcome;
  }
  return renameToFreeName(context, { desiredName: edit.newName, path });
}

/**
 * Renames `path` to `desiredName`, or, if another entry of its folder has that name, to the first
 * free "name (2)", "name (3)"… Names are compared as the disk compares them, ignoring case and
 * Unicode form, and the entry's own name doesn't count as taken, so a rename of only its case
 * goes ahead.
 */
async function renameToFreeName(
  { library }: ApplyContext,
  rename: { path: string; desiredName: string },
): Promise<EditOutcome> {
  const { path, desiredName } = rename;
  const { name, parentId } = placeOf(path);
  const takenNames = new Set(
    (await library.namesIn(parentId))
      .filter((other) => other !== name)
      .map((other) => matchKeyOf(other)),
  );
  const newName = chooseFreeName({
    desiredName,
    isNameTaken: (candidate) => takenNames.has(matchKeyOf(candidate)),
  });
  if (newName === name) {
    return applied({});
  }
  const target = await targetAt({ library }, path);
  await library.rename(path, newName);
  const to = joinEntryId(parentId, newName);
  return renamed({ from: path, target, to });
}

/** What is at `path`, as a move's target, or `null` if nothing is. */
async function targetAt({ library }: Pick<ApplyContext, 'library'>, path: string) {
  const found = await library.look(path);
  return found && targetOf(found, () => library.countFilesInside(path));
}

/** A rename applied: the name's clock and kept edits go with it, and the log gets the move. */
function renamed(move: { from: string; target: PendingTarget | null; to: string }): EditOutcome {
  const { from, target, to } = move;
  return applied({
    editedValues: [{ path: to, value: 'name' }],
    fileChanges: target ? [{ fromPath: from, kind: 'moved', target, toPath: to }] : [],
    moved: { from, to },
  });
}

/**
 * The outcome of a rename a crash cut off after the entry was renamed: nothing is at `path`, and
 * the name asked for is in its folder. `null` otherwise.
 */
async function findRenameDone(
  { library }: ApplyContext,
  path: string,
  newName: string,
): Promise<EditOutcome | null> {
  const to = joinEntryId(placeOf(path).parentId, newName);
  if ((await library.look(path)) !== null) {
    return null;
  }
  const target = await targetAt({ library }, to);
  return target ? renamed({ from: path, target, to }) : null;
}

/** A name as the disk compares it: one Unicode form, and case ignored. */
function matchKeyOf(name: string): string {
  const parsed = normalizeLibraryPath(name);
  return parsed.kind === 'valid' ? parsed.value.matchKey : name.toLocaleLowerCase();
}
