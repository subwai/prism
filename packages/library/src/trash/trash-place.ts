import { isThere } from '#disk/is-there';
import { folderLocation } from '#disk/share/folder-location';
import { libraryTrashOf, type PrismTrashFolder, shareTopTrashOf } from '#disk/trash/prism-trash';
import type { PhotoLibrary } from '#library/library';
import { LIBRARY_ID_FILE } from '@prism/media';
import path from 'node:path';

/**
 * Where a library's runs to the Trash go:
 * - `library`: Prism's Trash inside the library's root folder. A host always keeps it there, as
 *   the Recycle Bin purges large videos at once and Docker has no Trash at all. The share
 *   connection keeps it there too once the library has an ID file, so both see the same Trash.
 * - `share`: Prism's Trash at the top of a network share, which has no Trash of its own, for a
 *   library with no ID file. This is how Prism has always kept it.
 * - `system`: the system's own Trash, for a folder on this computer with no ID file.
 */
export type TrashPlace =
  | ({ kind: 'library' } & PrismTrashFolder)
  | ({ kind: 'share' } & PrismTrashFolder)
  | { kind: 'system' };

/**
 * Where `library`'s runs to the Trash go now; see `TrashPlace`. Without a host or an ID file, it
 * is where it always was, so Prism stays a plain client that writes nothing new to the library.
 */
export async function findTrashPlace(
  library: Pick<PhotoLibrary, 'isOnHost' | 'root'>,
): Promise<TrashPlace> {
  if (library.isOnHost || (await isThere(path.join(library.root, LIBRARY_ID_FILE)))) {
    return { kind: 'library', ...libraryTrashOf(library.root) };
  }
  if ((await folderLocation(library.root)) === 'network') {
    return { kind: 'share', ...(await shareTopTrashOf(library.root)) };
  }
  return { kind: 'system' };
}
