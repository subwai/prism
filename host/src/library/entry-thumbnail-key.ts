import {
  generatePreviewFromBuffer,
  listedThumbnailKey,
  mediaKind,
  readVideoStill,
  type VideoStillOptions,
} from '@prism/media';

/** Thumbnail dimensions and quality matching `@prism/media`'s WebP thumbnail pipeline. */
const HOST_THUMBNAIL_EDGE_PX = 384;
const HOST_THUMBNAIL_QUALITY = 75;

/** Minimal catalog entry fields required to compute a client/host shared thumbnail key. */
export interface ThumbnailKeyEntry {
  /** Library-relative POSIX path (e.g. `2026/beach.jpg`). */
  id: string;
  /** Inode recorded by the host indexer, or `null`. */
  inode: string | null;
  /** Last modified timestamp (ms), or `null`. */
  modifiedMs: number | null;
  /** Byte length, or `null`. */
  size: number | null;
}

/**
 * Computes the exact thumbnail key shared between Prism Host's packed thumbnail store and every
 * client's local 5 GB thumbnail cache (matching `screen-candidates.ts`).
 */
export function entryThumbnailKey(entry: ThumbnailKeyEntry): string | null {
  if (entry.size === null || entry.modifiedMs === null) {
    return null;
  }
  const kind = mediaKind(entry.id);
  if (!kind) {
    return null;
  }
  return listedThumbnailKey(
    {
      file: entry.id,
      inode: entry.inode ?? '0',
      modifiedMs: entry.modifiedMs,
      size: entry.size,
    },
    kind === 'video',
  );
}

/**
 * Extracts a single opening frame from video `filePath` with `ffmpeg` and encodes it into a
 * Display P3 WebP thumbnail in memory so plain-Node Prism Host never needs Electron's thumbnailer.
 */
export async function renderVideoThumbnailBytes(
  filePath: string,
  signal: AbortSignal,
  options: VideoStillOptions = {},
): Promise<Uint8Array> {
  const stillPng = await readVideoStill(
    filePath,
    { height: HOST_THUMBNAIL_EDGE_PX, width: HOST_THUMBNAIL_EDGE_PX },
    signal,
    options,
  );
  const encoded = await generatePreviewFromBuffer(stillPng, {
    format: 'webp',
    maxEdge: HOST_THUMBNAIL_EDGE_PX,
    quality: HOST_THUMBNAIL_QUALITY,
    signal,
  });
  return encoded.data;
}
