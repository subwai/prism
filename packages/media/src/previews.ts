import { DECODING } from '#decoding';
import { heifThumbnail } from '#heif';
import type { ActiveAdjustments } from '#rendering/active-adjustments';
import {
  cameraPreviewAsShown,
  needsEngine,
  type PhotoToRender,
  renderWithEngine,
} from '#rendering/render-with-engine';
import type { DecodeSlot, StillImageReader } from '#thumbnails/generate-thumbnail';
import { isHeif, type PreviewFormat } from '@prism/shared';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

/** Long-edge pixel cap for screen-sized remote previews (~200 KB WebP on typical photos). */
export const PREVIEW_MAX_EDGE = 2560;

/** Default encoding quality (0–100) balancing sharpness at fit-to-screen with transfer size. */
export const PREVIEW_QUALITY = 82;

/** WebP compression effort (0–6) for on-demand remote previews. */
const PREVIEW_EFFORT = 4;

/**
 * How many pixels the longer edge of the camera's own JPEG in a RAW photo needs, to be shown as the
 * photo's preview. A smaller one looks soft on a large screen, so the RAW data is developed instead.
 */
const LEAST_CAMERA_PREVIEW_EDGE = 2000;

/** Options controlling preview dimensions and encoding. */
export interface PreviewOptions {
  /** Maximum long edge in pixels without enlarging smaller photos. Defaults to 2560. */
  maxEdge?: number;
  /** Output quality (1–100). Defaults to 82. */
  quality?: number;
  /** Output format (`'webp'` or `'jpeg'`). Defaults to `'webp'`. */
  format?: PreviewFormat;
}

/** Options for generating a screen-sized preview from a file on disk. */
export interface GeneratePreviewOptions extends PreviewOptions {
  /** Aborts reading or decoding if the user navigated past the photo. */
  signal: AbortSignal;
  /** The edits to show; `null` or left out without any. */
  adjustments?: ActiveAdjustments | null;
  /** Optional still-image reader for formats Sharp cannot decode directly (such as HEIF). */
  stillImage?: StillImageReader;
  /** Waits for a decode slot before running CPU-heavy image decoding. */
  decodeSlot?: DecodeSlot;
}

/** A generated screen-sized preview, upright and ready to serve to a remote viewer. */
export interface ScreenPreview {
  /** Encoded image bytes. */
  data: Uint8Array;
  /** Media type matching `data`. */
  type: 'image/webp' | 'image/jpeg';
  /** Output width in pixels after EXIF orientation. */
  width: number;
  /** Output height in pixels after EXIF orientation. */
  height: number;
}

function validatePreviewOptions(options: PreviewOptions): {
  format: PreviewFormat;
  maxEdge: number;
  quality: number;
} {
  const maxEdge = options.maxEdge ?? PREVIEW_MAX_EDGE;
  const quality = options.quality ?? PREVIEW_QUALITY;
  const format = options.format ?? 'webp';
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1) {
    throw new RangeError('Preview maxEdge must be a positive integer.');
  }
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new RangeError('Preview quality must be between 1 and 100.');
  }
  return { format, maxEdge, quality };
}

/**
 * Encodes an already-read image buffer into a sharp, Display P3, EXIF-oriented screen-sized
 * preview without upscaling smaller photos.
 */
export async function generatePreviewFromBuffer(
  input: Uint8Array,
  options: PreviewOptions & { signal?: AbortSignal } = {},
): Promise<ScreenPreview> {
  options.signal?.throwIfAborted();
  const { format, maxEdge, quality } = validatePreviewOptions(options);
  const resized = sharp(input, DECODING)
    .autoOrient()
    .resize({
      fit: 'inside',
      height: maxEdge,
      width: maxEdge,
      withoutEnlargement: true,
    })
    .withIccProfile('p3');

  const encoded =
    format === 'jpeg'
      ? resized.jpeg({ quality })
      : resized.webp({ effort: PREVIEW_EFFORT, quality });

  const { data, info } = await encoded.toBuffer({ resolveWithObject: true });
  options.signal?.throwIfAborted();
  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    height: info.height,
    type: format === 'jpeg' ? 'image/jpeg' : 'image/webp',
    width: info.width,
  };
}

/**
 * Encodes a screen-sized preview of an already-read photo, with its edits. A RAW photo without
 * edits shows the camera's own JPEG where that is large enough; see `cameraPreviewAsShown`.
 */
export async function encodePreview(
  photo: PhotoToRender,
  options: PreviewOptions & { signal: AbortSignal },
): Promise<ScreenPreview> {
  if (!needsEngine(photo)) {
    return generatePreviewFromBuffer(photo.bytes, options);
  }
  const { signal } = options;
  signal.throwIfAborted();
  const { format, maxEdge, quality } = validatePreviewOptions(options);
  const leastEdge = Math.min(LEAST_CAMERA_PREVIEW_EDGE, maxEdge);
  const cameraPreview = await cameraPreviewAsShown(photo, leastEdge);
  signal.throwIfAborted();
  if (cameraPreview) {
    return generatePreviewFromBuffer(cameraPreview, options);
  }
  const rendered = await renderWithEngine(photo, {
    halfSize: true,
    maxEdge,
    quality: Math.round(quality),
    type: format === 'jpeg' ? 'image/jpeg' : 'image/webp',
  });
  signal.throwIfAborted();
  return rendered;
}

/**
 * Generates a screen-sized preview for photo `source`, reading it once and decoding inside
 * `decodeSlot`. Falls back to `stillImage` (or the platform HEIF decoder for HEIF photos) only
 * when Sharp cannot decode the file directly.
 */
export async function generatePreview(
  source: string,
  options: GeneratePreviewOptions,
): Promise<ScreenPreview> {
  const { adjustments, signal, stillImage, decodeSlot = (decode) => decode() } = options;
  const { format, maxEdge, quality } = validatePreviewOptions(options);
  signal.throwIfAborted();

  const read = await readFile(source, { signal });
  return decodeSlot(async () => {
    signal.throwIfAborted();
    try {
      const photo = { adjustments, bytes: read, file: source };
      return await encodePreview(photo, { format, maxEdge, quality, signal });
    } catch (error) {
      signal.throwIfAborted();
      const fallback = stillImage ?? (isHeif(source) ? heifThumbnail : undefined);
      if (!fallback) {
        throw error;
      }
      // Sharp could not decode `read` directly (for example HEVC-encoded HEIF on prebuilt Sharp
      // binaries); fall back to `stillImage` or the platform HEIF decoder.
      const converted = await fallback(source, { height: maxEdge, width: maxEdge }, signal);
      return generatePreviewFromBuffer(converted, { format, maxEdge, quality, signal });
    }
  });
}
