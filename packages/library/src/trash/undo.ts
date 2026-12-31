import { besideFile, type FileMove } from '#disk/move-with-sidecar';
import { putAtFreePath } from '#disk/put-at-free-path';
import { itemsOf } from '#disk/trash/batch-manifest';
import { restoreFromBatch } from '#disk/trash/prism-trash';
import { putBackFromSystemTrash } from '#disk/trash/system-trash';
import type { PhotoLibrary } from '#library/library';
import { recordedSidecar } from '#sidecars/find-sidecar';
import { moveEntry } from '#sidecars/move-entry';
import { renamedSidecarName } from '#sidecars/renamed-sidecar-name';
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
 * How the sidecar at `landed`, called `name` beside the photo `photoName`, goes back beside the
 * photo at `photoTarget`. It takes the photo's name, so a photo that comes back as
 * `a (restored).jpg` has its edits in `a (restored).xmp`.
 */
function sidecarMoveBack(
  sidecar: { landed: string; name: string },
  photoName: string,
  photoTarget: string,
): FileMove {
  const name = renamedSidecarName({
    newPhotoName: path.basename(photoTarget),
    photoName,
    sidecarName: sidecar.name,
  });
  return { from: sidecar.landed, to: besideFile(photoTarget, name) };
}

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
    for (const { from, at, sidecarName } of await itemsOf(batch)) {
      const landed = path.join(batch, at);
      const sidecar =
        sidecarName === undefined
          ? null
          : { landed: besideFile(landed, sidecarName), name: sidecarName };
      const target = await putAtFreePath(from, (candidate) =>
        restoreFromBatch(
          batch,
          { from: landed, to: candidate },
          sidecar && sidecarMoveBack(sidecar, path.basename(from), candidate),
        ),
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
 * beside it under a restored name, with its kept rating. A photo and its sidecar come back
 * together, and either one's place being taken counts.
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
    for (const { id, landed, sidecar } of run.trashed.toReversed()) {
      // Kept ratings stayed at its ID, so they move only if it comes back elsewhere.
      const at = await putBack(id, (target) => {
        const item = { from: landed, to: target };
        const sidecarMove = sidecar ? sidecarMoveBack(sidecar, nameOf(id), target) : null;
        return run.batch
          ? restoreFromBatch(run.batch, item, sidecarMove)
          : putBackFromSystemTrash(item, sidecarMove);
      });
      if (at !== id) {
        await library.moveRatings(id, at).catch(() => null);
      }
    }
    for (const { from, to } of run.moved.toReversed()) {
      const source = await locateEntry(library, to);
      const sidecar = await recordedSidecar(library, to);
      await putBack(from, async (target) => {
        const at = joinEntryId(parentIdOf(from), path.basename(target));
        await moveEntry(library, {
          files: { from: source, to: target },
          from: to,
          sidecar,
          to: at,
        });
      });
    }
  } catch (error) {
    return { error: `Couldn’t put everything back: ${errorMessage(error)}`, renamed, restored };
  }
  return { renamed, restored };
}
