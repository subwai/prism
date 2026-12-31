import {
  hasThumbnail,
  listedThumbnailKey,
  mediaKind,
  type ThumbnailCache,
  thumbnailFile,
} from '@prism/media';

// A file's inode is its number on its disk, which a rename or move keeps.

/**
 * The key of the thumbnail a `cachedThumbnailURL` names by what a read of its folder found, so it
 * is found with no call to the library worker: each call waited its turn behind whatever the worker
 * and its catalog were reading, a tile at a time. `null` if the URL does not say enough: an entry
 * listed before the catalog kept inodes, or on a disk that reports none, whose thumbnail goes by
 * the file's canonical path, which only the worker knows.
 */
export function listedKeyOf(url: URL, entryId: string): string | null {
  const inode = url.searchParams.get('inode');
  const size = Number(url.searchParams.get('size') ?? Number.NaN);
  const modifiedMs = Number(url.searchParams.get('modified') ?? Number.NaN);
  if (!inode || inode === '0' || !Number.isFinite(size) || !Number.isFinite(modifiedMs)) {
    return null;
  }
  // The path is left out of a key that goes by inode.
  return listedThumbnailKey(
    {
      adjustmentsHash: url.searchParams.get('adjustments'),
      file: entryId,
      inode,
      modifiedMs,
      size,
    },
    mediaKind(entryId) === 'video',
  );
}

/**
 * The file of thumbnail `key` if `cache` has it, found with one look at the file, or a second
 * where earlier versions kept it until they are moved. It is marked as used, as the worker marks
 * the ones it finds, so pruning keeps it.
 */
export async function listedThumbnailFile(
  cache: ThumbnailCache,
  key: string,
): Promise<string | null> {
  return (await hasThumbnail(cache, key)) ? thumbnailFile(cache.directory, key) : null;
}
