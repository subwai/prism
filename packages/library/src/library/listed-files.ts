import type { Catalog } from '@prism/catalog';
import {
  type ActiveAdjustments,
  activeAdjustments,
  type ListedFile,
  mediaKind,
} from '@prism/media';
import { fileOfEntry } from '@prism/shared/entry-files';

// What the catalog knows of a photo's or video's file, without a look at the disk, which on a
// network share is the slow part of finding a thumbnail. A file's inode is its number on its disk,
// which a rename or move keeps.

/**
 * The photo or video `entryId` in the library at `root`, as the catalog last listed it. `null` if
 * the catalog has not listed it since it started keeping inodes; then a look at the disk is needed.
 */
export async function findListedFile(
  catalog: Catalog,
  root: string,
  entryId: string,
): Promise<ListedFile | null> {
  const [known] = await catalog.call('catalogEntriesAt', [entryId]);
  if (!known || !mediaKind(entryId) || known.kind === 'directory') {
    return null;
  }
  const { adjustmentsHash, inode, modifiedMs, size } = known;
  if (inode === null || modifiedMs === null || size === null) {
    return null;
  }
  // IDs are paths inside the canonical root, as folders list them, and links are not listed.
  return { adjustmentsHash, file: fileOfEntry(root, entryId), inode, modifiedMs, size };
}

/** The edits made to the photo `entryId` in Lightroom, or `null` if there are none to show. */
export async function findAdjustments(
  catalog: Catalog,
  entryId: string,
): Promise<ActiveAdjustments | null> {
  return mediaKind(entryId) === 'image'
    ? activeAdjustments(await catalog.call('entryAdjustmentsAt', entryId))
    : null;
}
