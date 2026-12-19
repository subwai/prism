import { rateEntry, ratingOf } from '#data/edits/ratings';
import { addPhotos } from '#data/outbox/add-photos';
import { pinFolder } from '#data/pinned-originals/pin-folder';
import type { LibrarySession } from '#data/session/library-session';
import { prismTrashAction, refreshPrismTrash } from '#data/trash/prism-trash';
import { trashRunsOf } from '#data/trash/runs';
import type { TrashChoices, TrashDestination } from '@prism/shared';

/** The intents of the library's action that need only the session, which shows what they do. */
const INTENTS = new Set([
  'add-photos',
  'delete-trash-batch',
  'empty-prism-trash',
  'pin-folder',
  'put-back-trash-batch',
  'rate',
  'trash',
  'undo-trash',
]);

/** Whether the library's action takes `intent` to the session alone, so nothing reads again. */
export function isSessionIntent(intent: unknown) {
  return INTENTS.has(String(intent));
}

/**
 * Carries out a form of the library's action that needs only `library`: adding photos to a
 * library on a host or pinning one of its folders, rating an entry,
 * moving a view's plan to the Trash and undoing it, or putting back, deleting or emptying what
 * is in Prism's Trash. `null` for any other.
 */
export async function sessionAction(library: LibrarySession, form: FormData) {
  switch (form.get('intent')) {
    case 'add-photos': {
      // The worker's outbox write makes views read again, so the photos show where they go.
      return addPhotos(String(form.get('folderId')));
    }
    case 'pin-folder': {
      // The worker reports the new pins in its activity, which the toolbar's button reads.
      return pinFolder(String(form.get('folderId')), form.get('isPinned') === 'true');
    }
    case 'rate': {
      // The session shows the rating wherever the entry is on screen.
      return rateEntry(library, String(form.get('entryId')), ratingOf(form.get('rating')));
    }
    case 'trash': {
      const choices = JSON.parse(String(form.get('choices'))) as TrashChoices;
      const result = await trashRunsOf(library).run({
        choices,
        destination: String(form.get('destination')) as TrashDestination,
        entries: Number(form.get('entries')),
        version: Number(form.get('version')),
        viewId: String(form.get('viewId')),
      });
      await refreshPrismTrash(library);
      return result;
    }
    case 'undo-trash': {
      const result = await trashRunsOf(library).undo(String(form.get('runId')));
      await refreshPrismTrash(library);
      return result;
    }
    default: {
      return prismTrashAction(library, form);
    }
  }
}
