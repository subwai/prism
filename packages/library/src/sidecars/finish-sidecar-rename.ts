import { renameInFolder } from '#disk/rename-in-folder';
import type { PhotoLibrary } from '#library/library';
import { findSidecar } from '#sidecars/find-sidecar';
import type { EntryMove } from '#sidecars/move-entry';
import { renamedSidecarName } from '#sidecars/renamed-sidecar-name';
import { joinEntryId, nameOf, parentIdOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';

/**
 * Finishes the rename of a photo that a crash cut off after the photo itself was renamed, from
 * `from` to `to`: a sidecar still under the old name is renamed too. Returns the sidecar's move,
 * whether it was made now or before the crash, or `null` if the photo has no sidecar.
 */
export async function finishSidecarRename(
  library: PhotoLibrary,
  { from, to }: EntryMove,
): Promise<EntryMove | null> {
  const folderId = parentIdOf(from);
  const [photoName, newPhotoName] = [nameOf(from), nameOf(to)];
  const renamed = await findSidecar(library, to);
  if (renamed) {
    const oldName = renamedSidecarName({
      newPhotoName: photoName,
      photoName: newPhotoName,
      sidecarName: renamed.name,
    });
    return oldName === renamed.name
      ? null
      : { from: joinEntryId(folderId, oldName), to: joinEntryId(folderId, renamed.name) };
  }
  const leftBehind = await findSidecar(library, from);
  if (!leftBehind) {
    return null;
  }
  const newName = renamedSidecarName({ newPhotoName, photoName, sidecarName: leftBehind.name });
  const move = { from: joinEntryId(folderId, leftBehind.name), to: joinEntryId(folderId, newName) };
  await renameInFolder(fileOfEntry(library.root, move.from), newName);
  // The catalog pairs it with the photo again.
  await library.describeChanges([move.from, move.to].map((id) => ({ id, parentId: folderId })));
  return move;
}
