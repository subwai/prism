import type { PhotoFile, UnreadPhoto } from '@prism/catalog';
import { fileOfEntry } from '@prism/shared/entry-files';

/**
 * The photo's file as its folder's read listed it, or `null` if that read could not look at it.
 * The catalog finds details it kept, or was handed over, of the same file by these values.
 */
export function fileAsListed(root: string, photo: UnreadPhoto): PhotoFile | null {
  const { id, modifiedMs, size } = photo;
  if (size === null || modifiedMs === null) {
    return null;
  }
  return { file: fileOfEntry(root, id), id, inode: photo.inode ?? '0', modifiedMs, size };
}
