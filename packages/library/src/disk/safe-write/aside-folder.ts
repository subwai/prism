import { isNotEmpty, isNotFound } from '#disk/fs-errors';
import { PRISM_ASIDE } from '@prism/media';
import { randomUUID } from 'node:crypto';
import { rmdir } from 'node:fs/promises';
import path from 'node:path';

// While a new copy is swapped in for a file, the original waits in one folder at the library's
// root, which every connection ignores, as it ignores the Trash. It is renamed there, never
// copied, and deleted once the new copy is in place and checked.

/** A free name in the aside folder at `root`. */
export function asidePathIn(root: string): string {
  return path.join(root, PRISM_ASIDE, randomUUID());
}

/**
 * Removes the aside folder at `root` if it is empty, so the share connection leaves no new folder
 * in the library. Another writer, such as a Mac over the share, may still be using it, which
 * leaves it in place.
 */
export async function removeAsideFolderIfEmpty(root: string): Promise<void> {
  try {
    await rmdir(path.join(root, PRISM_ASIDE));
  } catch (error) {
    if (!isNotFound(error) && !isNotEmpty(error)) {
      throw error;
    }
  }
}
