import type { ApplyContext } from '#notes/applying/apply-context';
import { checkFileEdit } from '#notes/applying/edit-checks';
import { applied, type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { writeOf } from '#notes/applying/file-changes';
import { canHoldKeywords } from '@prism/media';
import type { Note, NoteEdit } from '@prism/sync';

type ChangeKeyword = Extract<NoteEdit, { kind: 'change-keyword' }>;

/**
 * Adds a note's keyword to its video, or takes it out. Each keyword merges on its own, so its
 * clock is kept by the keyword, in lower case, as keywords match whatever their case. As with a
 * rating, what is kept of the edit stays at the video's own path even if it is in the Trash.
 */
export async function applyKeyword(
  context: ApplyContext,
  note: Note,
  edit: ChangeKeyword,
): Promise<EditOutcome> {
  const { path } = edit.file;
  if (!canHoldKeywords(path)) {
    return setAside(
      'cannot-apply',
      'Prism can write keywords only into MP4, MOV and M4V videos for now.',
    );
  }
  const value = `keyword:${edit.keyword.trim().toLocaleLowerCase()}`;
  const check = await checkFileEdit(context, { file: edit.file, note, value });
  if (check.kind === 'stop') {
    return check.outcome;
  }
  const { currentPath } = check.found;
  const changedRanges = await context.library.changeKeyword(currentPath, {
    action: edit.action,
    keyword: edit.keyword,
  });
  const after = await context.library.look(currentPath);
  return applied({
    editedValues: [{ path, value }],
    fileChanges: writeOf({ after, before: check.found, changedRanges, path: currentPath }),
    writtenFile: after?.kind === 'file' ? { path, ...after } : null,
  });
}
