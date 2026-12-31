import { statExactly } from '#disk/exact-stats';
import { inodeOf, listable } from '@prism/media';
import { joinEntryId, parentIdOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** Companion `.xmp` file metadata collected during a folder read or watcher check. */
export interface ListedSidecar {
  /** Exact filename on disk, e.g. `'IMG_0001.xmp'`. */
  name: string;
  size: number;
  modifiedMs: number;
  inode: string | null;
}

/**
 * Reads the UTF-8 text of companion sidecar `sidecarName` beside `photoId` in `root`, in one open
 * with no preceding `stat`.
 */
export function readSidecarText(
  root: string,
  photoId: string,
  sidecarName: string,
  signal?: AbortSignal,
): Promise<string> {
  const sidecarId = joinEntryId(parentIdOf(photoId), sidecarName);
  return readFile(fileOfEntry(root, sidecarId), { encoding: 'utf8', signal });
}

/**
 * Lists regular files inside `folderId` whose name satisfies `matches`, calling `stat` only on
 * matching files so a watcher event on one `.xmp` never stats unrelated photos in a large folder.
 * Returns `null` if the folder does not exist on disk.
 */
export async function listMatchingSidecarsInFolder(
  root: string,
  folderId: string,
  matches: (name: string) => boolean,
): Promise<ListedSidecar[] | null> {
  const directory = fileOfEntry(root, folderId);
  let dirents;
  try {
    dirents = listable(await readdir(directory, { withFileTypes: true }));
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
  const matching = dirents.filter((dirent) => dirent.isFile() && matches(dirent.name));
  const stats = await Promise.all(
    matching.map(async (dirent): Promise<ListedSidecar | null> => {
      try {
        const info = await statExactly(path.join(directory, dirent.name));
        return info.isFile()
          ? {
              inode: inodeOf(info),
              modifiedMs: info.mtimeMs,
              name: dirent.name,
              size: info.size,
            }
          : null;
      } catch (error) {
        if (isNotFoundOrNotAFolder(error)) {
          return null;
        }
        throw error;
      }
    }),
  );
  return stats.filter((item): item is ListedSidecar => item !== null);
}
