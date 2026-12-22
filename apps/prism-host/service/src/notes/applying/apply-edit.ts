import { applyAdd } from '#notes/applying/apply-add';
import type { ApplyContext } from '#notes/applying/apply-context';
import { applyKeyword } from '#notes/applying/apply-keyword';
import { applyFileRating, applyFolderRating } from '#notes/applying/apply-rating';
import { applyFileRename, applyFolderRename } from '#notes/applying/apply-rename';
import { applyTrash } from '#notes/applying/apply-trash';
import type { EditOutcome } from '#notes/applying/edit-outcome';
import type { Note } from '@prism/sync';

/** Applies the edit a note records to the library, by its kind. */
export function applyEdit(context: ApplyContext, note: Note): Promise<EditOutcome> {
  const { edit } = note;
  switch (edit.kind) {
    case 'rate-file': {
      return applyFileRating(context, note, edit);
    }
    case 'rate-folder': {
      return applyFolderRating(context, note, edit);
    }
    case 'change-keyword': {
      return applyKeyword(context, note, edit);
    }
    case 'rename-file': {
      return applyFileRename(context, note, edit);
    }
    case 'rename-folder': {
      return applyFolderRename(context, note, edit);
    }
    case 'trash': {
      return applyTrash(context, edit);
    }
    case 'add-file': {
      return applyAdd(context, note, edit);
    }
    default: {
      return edit satisfies never;
    }
  }
}
