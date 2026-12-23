import { generatePreviewFromBuffer, readVideoStill, type VideoStillOptions } from '@prism/media';

/** Thumbnail dimensions and quality matching `@prism/media`'s WebP thumbnail pipeline. */
const HOST_THUMBNAIL_EDGE_PX = 384;
const HOST_THUMBNAIL_QUALITY = 75;

/**
 * Extracts a single opening frame from video `filePath` with `ffmpeg` and encodes it into a
 * Display P3 WebP thumbnail in memory so plain-Node Prism Host never needs Electron's thumbnailer.
 */
export async function renderVideoThumbnail(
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
