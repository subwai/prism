import { isThere } from '#disk/is-there';
import { besideFile, type FileMove, moveSidecarAfterPhoto } from '#disk/move-with-sidecar';
import { isPathFree, type LandedInTrash } from '#disk/trash/entry-moves';
import { errorMessage } from '@prism/shared';
import { restoreItem, trashItem } from '@prism/trash';
import path from 'node:path';

/**
 * Moves `file` to the system's Trash, with the sidecar beside it called `sidecarName` if it has one,
 * and resolves with where they landed. If the sidecar can't go, the photo comes back.
 */
export async function moveToSystemTrash(
  file: string,
  sidecarName: string | null,
): Promise<LandedInTrash> {
  const sidecar = sidecarName === null ? null : besideFile(file, sidecarName);
  // Looked at first, as the system's Trash doesn't say with a code that nothing was there.
  const hasSidecar = sidecar !== null && (await isThere(sidecar));
  const landed = await trashItem(file);
  if (!hasSidecar) {
    return { landed, sidecarLanded: null };
  }
  const sidecarLanded = await moveSidecarAfterPhoto({
    moveSidecar: () => trashItem(sidecar),
    putPhotoBack: () => restoreItem(landed, file),
    sidecarName: path.basename(sidecar),
  });
  return { landed, sidecarLanded };
}

/** Rejects with `EEXIST` if something is at `file`, as `restoreItem` would replace it. */
async function requireFreePath(file: string): Promise<void> {
  if (!(await isPathFree(file))) {
    const error = new Error(
      `EEXIST: file already exists, restore '${file}'`,
    ) as NodeJS.ErrnoException;
    error.code = 'EEXIST';
    throw error;
  }
}

/**
 * Moves an `item` of the system's Trash back, with a photo's `sidecar`, refusing with `EEXIST`
 * before either moves if a place is taken.
 */
export async function putBackFromSystemTrash(
  item: FileMove,
  sidecar: FileMove | null,
): Promise<void> {
  await requireFreePath(item.to);
  if (sidecar) {
    await requireFreePath(sidecar.to);
  }
  await restoreItem(item.from, item.to);
  if (!sidecar) {
    return;
  }
  try {
    await restoreItem(sidecar.from, sidecar.to);
  } catch (error) {
    // The photo stays: it is safer back in its folder than put in the Trash again.
    const [name, sidecarName] = [item.to, sidecar.to].map((file) => path.basename(file));
    throw new Error(
      `“${name}” is back, but its sidecar “${sidecarName}” isn’t: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}
