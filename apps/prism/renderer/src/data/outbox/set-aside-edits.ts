import type { SetAsideEdit } from '@prism/shared';
import { queryOptions } from '@tanstack/react-query';

/** The edits the primary host set aside, from the library's outbox. Dismissing changes them. */
export function setAsideEditsQuery() {
  return queryOptions({
    queryFn: () => globalThis.app.outbox.setAsideEdits(),
    queryKey: ['set-aside-edits'],
  });
}

/** What an edit does, in a word or two, by its note's kind. */
const EDIT_NAMES: Record<string, string> = {
  'add-file': 'Added photo',
  'change-keyword': 'Keyword',
  'rate-file': 'Rating',
  'rate-folder': 'Folder rating',
  'rename-file': 'Rename',
  'rename-folder': 'Folder rename',
  trash: 'Move to Trash',
};

/** The words for one set-aside edit's row: what it was, of what, and why the host left it. */
export function describeSetAsideEdit(edit: SetAsideEdit) {
  return {
    title: `${EDIT_NAMES[edit.editKind] ?? 'Edit'} · ${edit.path === '.' ? 'the whole library' : edit.path}`,
    why: edit.detail,
  };
}
