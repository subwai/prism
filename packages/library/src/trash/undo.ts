import { putAtFreePath } from '#disk/put-at-free-path';
import { itemsOf } from '#disk/trash/batch-manifest';
import { moveOnDisk } from '#disk/trash/entry-moves';
import { restoreFromBatch } from '#disk/trash/prism-trash';
import { putBackFromSystemTrash } from '#disk/trash/system-trash';
import type { PhotoLibrary } from '#library/library';
import { locateEntry, type TrashRun } from '#trash/run';
import {
  errorMessage,
  joinEntryId,
  nameOf,
  parentIdOf,
  type TrashUndoSummary,
} from '@prism/shared';
import { entryIdOfFile, fileOfEntry } from '@prism/shared/entry-files';
import path from 'node:path';

/**
 * Puts back everything the batch of Prism's Trash at `batch` holds where its manifest says it
 * came from, with Undo's restored names where a place was taken, and takes the batch away once
 * empty. Entries put back in `library` under a restored name take their kept ratings along.
 */
export async function putBackBatch(
  library: PhotoLibrary,
  batch: string,
): Promise<TrashUndoSummary> {
  let restored = 0;
  const renamed: string[] = [];
  try {
    for (const { from, at } of await itemsOf(batch)) {
      const target = await putAtFreePath(from, (candidate) =>
        restoreFromBatch(batch, path.join(batch, at), candidate),
      );
      restored += 1;
      if (target !== from) {
        renamed.push(path.basename(target));
        const was = entryIdOfFile(library.root, from);
        const is = entryIdOfFile(library.root, target);
        if (was !== null && is !== null) {
          await library.moveRatings(was, is).catch(() => null);
        }
      }
    }
  } catch (error) {
    return { error: `Couldn’t put everything back: ${errorMessage(error)}`, renamed, restored };
  }
  return { renamed, restored };
}

/**
 * Puts back what `run` moved: what went to the Trash first, as entries moved out may go back
 * into folders among them, then those. An entry whose place was taken meanwhile comes back
 * beside it under a restored name, with its kept rating.
 */
export async function undoTrashRun(library: PhotoLibrary, run: TrashRun) {
  let restored = 0;
  const renamed: string[] = [];
  /** Puts an entry back at `entryId`, or beside it; resolves with the ID it came back at. */
  const putBack = async (entryId: string, put: (target: string) => Promise<void>) => {
    const target = await putAtFreePath(fileOfEntry(library.root, entryId), put);
    const id = joinEntryId(parentIdOf(entryId), path.basename(target));
    if (id !== entryId) {
      renamed.push(nameOf(id));
    }
    restored += 1;
    return id;
  };
  try {
    for (const { id, landed } of run.trashed.toReversed()) {
      // Kept ratings stayed at its ID, so they move only if it comes back elsewhere.
      const at = await putBack(id, (target) =>
        run.batch
          ? restoreFromBatch(run.batch, landed, target)
          : putBackFromSystemTrash(landed, target),
      );
      if (at !== id) {
        await library.moveRatings(id, at).catch(() => null);
      }
    }
    for (const { from, to } of run.moved.toReversed()) {
      const source = await locateEntry(library, to);
      await putBack(from, async (target) => {
        const at = joinEntryId(parentIdOf(from), path.basename(target));
        await library.move(to, at, async () => {
          await moveOnDisk(source, target);
          return library.entryAt(at, parentIdOf(at));
        });
      });
    }
  } catch (error) {
    return { error: `Couldn’t put everything back: ${errorMessage(error)}`, renamed, restored };
  }
  return { renamed, restored };
}
