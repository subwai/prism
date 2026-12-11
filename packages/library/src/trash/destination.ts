import { deleteOnVolume } from '#disk/trash/delete-on-volume';
import { deviceOf } from '#disk/trash/entry-moves';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { moveToSystemTrash } from '#disk/trash/system-trash';
import type { TrashPlace } from '#trash/trash-place';
import { errorMessage, type TrashedView, type TrashLocation } from '@prism/shared';

/** Where a run's entries go: the system's Trash, a batch of Prism's Trash, or nowhere. */
export interface TrashDestination {
  kind: TrashLocation['destination'];
  /** Moves `file` there, or deletes it; resolves with where it is now. */
  put: (file: string) => Promise<string>;
  /** The batch of Prism's Trash they go into, or `null` for the system's, or for none. */
  batch: string | null;
  /**
   * Records what went so far, and from then on each as it goes; see `PrismTrashBatch.keepSaved`.
   */
  keepSaved: () => Promise<void>;
}

/** The `keepSaved` of a destination that records nothing. */
const NOTHING_TO_RECORD = () => Promise.resolve();

export const SYSTEM_TRASH: TrashDestination = {
  batch: null,
  keepSaved: NOTHING_TO_RECORD,
  kind: 'system',
  put: moveToSystemTrash,
};

/** Where a run of the library at `root` goes when Prism can keep no Trash there: nowhere. */
export async function deleteForGood(root: string): Promise<TrashDestination> {
  const dev = await deviceOf(root);
  return {
    batch: null,
    keepSaved: NOTHING_TO_RECORD,
    kind: 'delete',
    put: async (file) => {
      await deleteOnVolume(file, dev);
      return file;
    },
  };
}

/**
 * Where a run of `view` of the library at `root` goes, kept at `place`: the system's Trash, or a
 * new batch of Prism's Trash, which remembers `view`.
 */
export async function trashDestinationFor(
  root: string,
  place: TrashPlace,
  view?: TrashedView,
): Promise<TrashDestination> {
  if (place.kind === 'system') {
    return SYSTEM_TRASH;
  }
  try {
    const run = view && { view };
    const batch =
      place.kind === 'library'
        ? await PrismTrashBatch.openInLibrary(root, run)
        : await PrismTrashBatch.open(root, { top: place.top, ...run });
    return {
      batch: batch.dir,
      keepSaved: () => batch.keepSaved(),
      kind: 'prism',
      put: (file) => batch.put(file),
    };
  } catch (error) {
    throw new Error(`Prism can’t keep its Trash here: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}
