import type { NotesLibrary } from '#notes/applying/notes-library';
import { OWNER_CONFIRMATION_LIMIT } from '#notes/owner-confirmation';
import type { NoteEdit } from '@prism/sync';

/**
 * How many items a note moves or renames, as the owner's confirmation counts them: a folder counts
 * with everything inside it. Counting stops a little past the limit, as only "more than the limit"
 * matters, so a note about a folder of a million photos costs a count of about 500 catalog rows.
 */
export function countItemsMoved(library: NotesLibrary, edit: NoteEdit): number {
  switch (edit.kind) {
    case 'rename-folder': {
      return 1 + library.countInside(edit.folder.path, OWNER_CONFIRMATION_LIMIT + 1);
    }
    case 'trash': {
      return countPlannedItems(library, edit);
    }
    case 'rate-file':
    case 'rate-folder':
    case 'change-keyword':
    case 'rename-file':
    case 'add-file': {
      return 1;
    }
    default: {
      return edit satisfies never;
    }
  }
}

/** The planned entries of a Trash note, with what is inside each planned folder. */
function countPlannedItems(
  library: NotesLibrary,
  trash: Extract<NoteEdit, { kind: 'trash' }>,
): number {
  let count = 0;
  for (const { path } of trash.plannedEntries) {
    count += 1 + library.countInside(path, OWNER_CONFIRMATION_LIMIT + 1);
    if (count > OWNER_CONFIRMATION_LIMIT) {
      return count;
    }
  }
  return count;
}
