import { hasLibraryCopyNote } from '#disk/library-copy-note';
import { batchFoldersIn, shareTopTrashOf } from '#disk/trash/prism-trash';
import { moveBatchIntoLibraryTrash, type ShareBatchMove } from '#disk/trash/share-batch-move';
import type { PhotoLibrary } from '#library/library';
import { findTrashPlace } from '#trash/trash-place';

// The scheduler's key for the move. Folder reads' keys begin `read ` or `folder times `, so it
// never joins one of them.
const JOB_KEY = 'move the share’s Trash into the library';

/** What the move of the share's Trash into the library's own did, batch by batch. */
export type ShareTrashMove =
  /**
   * Nothing to move: the library keeps no Trash inside it, it is at the top of its share, or the
   * folder is only a copy of a library, which takes no changes.
   */
  | { kind: 'not needed' }
  /** Each batch at the top of the share, by its folder there, with what its move did. */
  | { kind: 'done'; batches: { batch: string; move: ShareBatchMove }[] };

/**
 * Moves the batches of Prism's Trash that are at the top of the library's share, and hold only
 * entries of the library, into the Trash inside the library; see `share-batch-move.ts`. A share
 * connection kept its Trash at the share's top before the library had an ID file, and keeps it
 * inside the library from then on, so the share connection and a host see the same Trash.
 *
 * It runs as one background job of the library's scheduler, after the window's own folder reads.
 * Batches are few, and each takes a few calls whatever it holds: one rename moves all its items.
 * If the share goes offline part-way, the scheduler holds the job until the share is back and
 * runs it again, and the move goes on from where it stopped. Once every batch has moved, it looks
 * at the share's Trash and finds nothing left to do.
 */
export function moveShareTrashIntoLibrary(library: PhotoLibrary): Promise<ShareTrashMove> {
  const { root, scheduler, share } = library;
  return scheduler.run(
    'folder',
    JOB_KEY,
    () => 'background',
    async (signal) => {
      if ((await findTrashPlace(library)).kind !== 'library') {
        return { kind: 'not needed' };
      }
      const shareTrash = await shareTopTrashOf(root);
      if (shareTrash.top === root || (await hasLibraryCopyNote(root))) {
        return { kind: 'not needed' };
      }
      const batches = [];
      for (const batch of await batchFoldersIn(shareTrash.trash)) {
        signal.throwIfAborted();
        // A look at a share that stopped answering takes a minute to fail; the scheduler waits.
        share.throwIfOffline();
        batches.push({ batch, move: await moveBatchIntoLibraryTrash(batch, root) });
      }
      return { batches, kind: 'done' };
    },
  );
}
