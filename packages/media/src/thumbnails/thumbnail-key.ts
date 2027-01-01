import type { ActiveAdjustments } from '#rendering/active-adjustments';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';

// A file's inode is its number on its disk, which a rename or move keeps.

// How thumbnails are made. Each of these is part of every thumbnail's key, so changing one
// makes new thumbnails rather than showing old ones made another way.
export const QUALITY = 75;
// WebP's encoding effort, from 0 to 6: images this small lose little to a quicker encode.
export const EFFORT = 2;
export const THUMBNAIL_EDGE = 384;
const PIPELINE = 'webp-v4';
/**
 * The version of how photos' edits are rendered. Raise it when edits show differently, and only the
 * thumbnails and previews of edited photos are made again.
 */
export const RENDER_PIPELINE_VERSION = 4;

/** What Node's `stat` says of a file, with its inode exactly where Node's number rounds it. */
export interface FileStats extends Stats {
  /** The file's inode, given when it is too large for `ino`, a JavaScript number, to hold. */
  exactInode?: string;
}

/** A photo or video as it was when its thumbnail was asked for. */
export interface ThumbnailSource {
  file: string;
  info: FileStats;
  /** The edits its thumbnail shows; `null` or left out without any. */
  adjustments?: ActiveAdjustments | null;
}

/** A photo or video as a read of its folder described it, which is enough to name its thumbnail. */
export interface ListedFile {
  /** Its canonical path. */
  file: string;
  /** As `inodeOf` spells it. */
  inode: string;
  size: number;
  modifiedMs: number;
  /** Names its edits, which its thumbnail shows; `null` or left out without any. */
  adjustmentsHash?: string | null;
}

/**
 * A file's inode as thumbnails' names and the catalog spell it: `'0'` where the disk reports none.
 */
export function inodeOf(info: Pick<FileStats, 'exactInode' | 'ino'>): string {
  return info.exactInode ?? String(info.ino);
}

/**
 * Names the thumbnail of `source`, or of a still image from it if it is a `video`.
 *
 * A file is known by its inode rather than its path, so renaming it, or a folder holding it,
 * keeps its thumbnail. Some network disks report no inode, so those files go by path. The
 * device is left out: the system numbers a volume afresh each time it mounts, so a network
 * share that reconnects, or a disk plugged in again, would lose every thumbnail. Two volumes'
 * files can share an inode, but hardly their size and modification time to the fraction of a
 * millisecond as well.
 *
 * Edits add to the key, so an edited photo gets a thumbnail of its own, and undoing the edit finds
 * the old one again. A photo without edits must keep the key it had before Prism knew of edits:
 * another key would make every thumbnail of the library again.
 *
 * Whenever this changes, or `PIPELINE` does, raise the version of `THUMBNAIL_DIRECTORY_NAME` in
 * the main process's `thumbnail-directory.ts`.
 */
export function thumbnailKey({ adjustments, file, info }: ThumbnailSource, video: boolean): string {
  return listedThumbnailKey(
    {
      adjustmentsHash: adjustments?.hash,
      file,
      inode: inodeOf(info),
      modifiedMs: info.mtimeMs,
      size: info.size,
    },
    video,
  );
}

/**
 * `thumbnailKey`, from what a read of its folder said rather than a look at it now, so a
 * cached thumbnail is found without the disk the photo is on.
 */
export function listedThumbnailKey(
  { adjustmentsHash, file, inode, size, modifiedMs }: ListedFile,
  video: boolean,
): string {
  const identity = inode === '0' ? file : `ino:${inode}`;
  const edits = adjustmentsHash ? ['adj', adjustmentsHash, RENDER_PIPELINE_VERSION] : [];
  return createHash('sha256')
    .update(
      JSON.stringify([
        identity,
        size,
        modifiedMs,
        THUMBNAIL_EDGE,
        QUALITY,
        video ? `${PIPELINE}-video` : PIPELINE,
        ...edits,
      ]),
    )
    .digest('hex');
}
