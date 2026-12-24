import type { HostLibraryRuntime } from '#library/host-library';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { lstat } from 'node:fs/promises';

/**
 * Which of `paths` the primary's library no longer holds, for a mirror about to delete them. The
 * catalog answers for nearly all. The rest are looked for on the disk, as the catalog leaves out
 * Prism's Trash and may not have read a new file yet.
 *
 * Returns `null` if the library's disk is offline, when everything would look gone.
 */
export async function findGonePaths(
  runtime: HostLibraryRuntime,
  paths: readonly string[],
): Promise<string[] | null> {
  const gone: string[] = [];
  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- few are looked for on the disk, in turn
    if (!runtime.isInCatalog(path) && !(await isOnDisk(runtime.library.root, path))) {
      gone.push(path);
    }
  }
  // Asked after looking, so a disk that went away meanwhile is noticed.
  return gone.length === 0 || (await runtime.checkOnline()) ? gone : null;
}

async function isOnDisk(root: string, path: string): Promise<boolean> {
  try {
    await lstat(fileOfEntry(root, path));
    return true;
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}
