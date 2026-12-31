import { mediaKind } from '#kinds';
import { listedThumbnailKey } from '#thumbnails/thumbnail-key';

/** What a catalog's entry must say of a file to name its thumbnail. */
export interface EntryWithFileState {
  /** The entry's ID: its path in the library, with `/` between names. */
  id: string;
  /** The file's inode, its number on its disk, or `null` if the disk gives none. */
  inode: string | null;
  /** When the file was last changed, or `null` if the catalog doesn't know. */
  modifiedMs: number | null;
  /** The file's size in bytes, or `null` if the catalog doesn't know. */
  size: number | null;
  /** Names the photo's edits; `null` or left out without any. */
  adjustmentsHash?: string | null;
}

/**
 * The key of a catalog entry's thumbnail, or `null` for an entry that has none, such as a folder.
 * Prism Host stores its thumbnails under these keys, and Prism looks for the same keys in its own
 * cache, so both sides must make them here: a difference would have every thumbnail sent again.
 */
export function entryThumbnailKey(entry: EntryWithFileState): string | null {
  const { adjustmentsHash, id, inode, modifiedMs, size } = entry;
  const kind = mediaKind(id);
  if (size === null || modifiedMs === null || !kind) {
    return null;
  }
  return listedThumbnailKey(
    { adjustmentsHash, file: id, inode: inode ?? '0', modifiedMs, size },
    kind === 'video',
  );
}
