import type { SetAsideEdit } from '@prism/shared';
import { queryOptions } from '@tanstack/react-query';

/** The edits the primary host set aside, from the library's outbox. Dismissing changes them. */
export function setAsideEditsQuery() {
  return queryOptions({
    queryFn: () => globalThis.app.outbox.setAsideEdits(),
    queryKey: ['set-aside-edits'],
  });
}

/** What an edit did, as the list of set-aside edits names it, from its note's kind. */
export function describeEditKind(editKind: string): string {
  const names: Record<string, string> = {
    'add-file': 'Added photo',
    'change-keyword': 'Keyword',
    'rate-file': 'Rating',
    'rate-folder': 'Folder rating',
    'rename-file': 'Rename',
    'rename-folder': 'Folder rename',
    trash: 'Move to Trash',
  };
  return names[editKind] ?? 'Edit';
}

/** The words for one set-aside edit's row: what it was, of what, and why the host left it. */
export function describeSetAsideEdit(edit: SetAsideEdit) {
  return {
    title: `${describeEditKind(edit.editKind)} · ${edit.path === '.' ? 'the whole library' : edit.path}`,
    why: edit.detail,
  };
}
