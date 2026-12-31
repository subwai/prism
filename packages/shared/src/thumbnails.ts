import type { FolderCover } from '#folders';
import type { PhotoEntry } from '#photos';

// A file's inode is its number on its disk, which a rename or move keeps.

/**
 * Returns the URL where the window loads `entry`'s thumbnail, if it is already cached, without
 * first asking for it to be made. The main process serves the cached file, or answers 404 if
 * there is none. In that case the worker makes the thumbnail once the entry is on screen, and
 * sends it as a `ThumbnailUpdate`.
 *
 * The query holds what the cache names a thumbnail by: the file's inode, size and modified
 * time, as a read of its folder found them. That lets the main process find the cached file
 * without asking the worker or the catalog. Without an inode, the worker looks it up instead.
 * An edited photo's thumbnail is named by its edits too.
 * The URL changes when the file does, and when `generation` goes up, which a refresh does so
 * the window loads every thumbnail again.
 */
export function cachedThumbnailURL(
  session: string,
  entry: PhotoEntry | FolderCover,
  generation = 0,
): string {
  const { metadata } = entry;
  const query = new URLSearchParams({ generation: String(generation) });
  if (metadata) {
    query.set('size', String(metadata.size));
    query.set('modified', String(metadata.modifiedMs));
  }
  if (metadata?.inode !== undefined) {
    query.set('inode', metadata.inode);
  }
  if (entry.adjustmentsHash) {
    query.set('adjustments', entry.adjustmentsHash);
  }
  return `media://thumbnail/${session}/${encodeURIComponent(entry.id)}?${query.toString()}`;
}

/** A still image of a video, which the window took from the video itself. */
export interface ThumbnailStillImage {
  entryId: string;
  /** The still image, encoded as an image file. */
  image: Uint8Array;
}

/** What asking for a thumbnail gives. */
export type ThumbnailResult =
  | {
      status: 'ready';
      url: string;
      /**
       * Names the edits the thumbnail shows; `null` or left out without any. The window skips a
       * thumbnail that shows other edits than the photo has now.
       */
      adjustmentsHash?: string | null;
    }
  /**
   * A video the system cannot take a still image of. The window can, and sends it with
   * `storeThumbnail`.
   */
  | { status: 'still-image-needed' }
  | { status: 'failed'; message: string };

/**
 * A thumbnail the worker made, or failed to make, which it sends to the window without being
 * asked. That happens for entries on screen and for entries just ahead of the scroll. The window
 * keeps the updates for the entries it shows and for tiles mounted just off screen. Thumbnails
 * already cached are not sent, as the window loads those itself.
 */
export type ThumbnailUpdate = ThumbnailResult & { entryId: string };

/** The image formats a host can send a screen-sized preview of a photo in. */
export const PREVIEW_FORMATS = ['webp', 'jpeg'] as const;
export type PreviewFormat = (typeof PREVIEW_FORMATS)[number];

/** Whether `text`, as a URL gives it, names a format a preview can have. */
export function isPreviewFormat(text: string): text is PreviewFormat {
  return PREVIEW_FORMATS.some((format) => format === text);
}
