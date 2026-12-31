import { readPhotoExifFromBytes } from '#exif';
import { heifThumbnail } from '#heif';
import { mediaKind } from '#kinds';
import {
  encodePreview,
  PREVIEW_MAX_EDGE,
  type PreviewOptions,
  type ScreenPreview,
} from '#previews';
import type { ActiveAdjustments } from '#rendering/active-adjustments';
import type { PhotoToRender } from '#rendering/render-with-engine';
import {
  type DecodeSlot,
  encodeThumbnail,
  type StillImageReader,
} from '#thumbnails/generate-thumbnail';
import { THUMBNAIL_EDGE } from '#thumbnails/thumbnail-key';
import { isHeif, type PhotoExif } from '@prism/shared';
import { readFile } from 'node:fs/promises';

/** Options for reading a photo's EXIF details, thumbnail, and optional preview in one read. */
export interface ReadPhotoOnceOptions {
  /** Aborts reading or decoding when cancelled. */
  signal: AbortSignal;
  /** The edits the thumbnail and preview show; `null` or left out without any. */
  adjustments?: ActiveAdjustments | null;
  /** Also encodes a screen-sized preview from the same buffer when `true` or an options object. */
  preview?: boolean | PreviewOptions;
  /** Renders a decodable image for formats Sharp cannot decode directly (such as HEIF). */
  stillImage?: StillImageReader;
  /** Waits for a decode slot before running CPU-heavy image decoding. */
  decodeSlot?: DecodeSlot;
}

/** EXIF details, WebP thumbnail bytes, and optional screen-sized preview from one photo read. */
export interface ReadPhotoOnceResult {
  /** EXIF metadata, keywords, rating, and site counts (matching `readExif`). */
  exif: PhotoExif;
  /** Display P3 WebP thumbnail bytes (matching `generateThumbnail`). */
  thumbnail: Uint8Array;
  /** Screen-sized preview when requested via `options.preview`. */
  preview?: ScreenPreview;
}

function previewOptionsOf(
  preview: boolean | PreviewOptions | undefined,
): PreviewOptions | undefined {
  if (!preview) {
    return undefined;
  }
  return preview === true ? {} : preview;
}

/** Encodes thumbnail and optional preview from one already-read photo. */
async function encodeOutputs(
  photo: PhotoToRender,
  previewOptions: PreviewOptions | undefined,
  signal: AbortSignal,
): Promise<{ thumbnail: Uint8Array; preview?: ScreenPreview }> {
  signal.throwIfAborted();
  const thumbnail = await encodeThumbnail(photo);
  signal.throwIfAborted();
  if (!previewOptions) {
    return { thumbnail };
  }
  const preview = await encodePreview(photo, { ...previewOptions, signal });
  return { preview, thumbnail };
}

/**
 * Reads photo `file` once and extracts its EXIF details, its Display P3 WebP thumbnail, and
 * optionally a screen-sized preview from that single buffer.
 *
 * Designed for Prism Host's background pass so multi-terabyte photo libraries are read off parity
 * disks once rather than twice. Falls back to `stillImage` (or the platform HEIF decoder for HEIF
 * photos) when Sharp cannot decode the file directly.
 */
export async function readPhotoOnce(
  file: string,
  options: ReadPhotoOnceOptions,
): Promise<ReadPhotoOnceResult> {
  if (mediaKind(file) !== 'image') {
    throw new Error(`readPhotoOnce only supports photo files: ${file}`);
  }
  const { adjustments, signal, stillImage, decodeSlot = (decode) => decode() } = options;
  const previewOptions = previewOptionsOf(options.preview);
  const targetEdge = previewOptions ? (previewOptions.maxEdge ?? PREVIEW_MAX_EDGE) : THUMBNAIL_EDGE;

  signal.throwIfAborted();
  const bytes = await readFile(file, { signal });
  signal.throwIfAborted();
  const exif = await readPhotoExifFromBytes(file, bytes);
  signal.throwIfAborted();

  const { thumbnail, preview } = await decodeSlot(async () => {
    signal.throwIfAborted();
    try {
      return await encodeOutputs({ adjustments, bytes, file }, previewOptions, signal);
    } catch (error) {
      signal.throwIfAborted();
      const fallback = stillImage ?? (isHeif(file) ? heifThumbnail : undefined);
      if (!fallback) {
        throw error;
      }
      // Sharp could not decode `bytes` directly (for example HEVC-encoded HEIF on prebuilt Sharp
      // binaries); fall back to `stillImage` or the platform HEIF decoder.
      const size = { height: targetEdge, width: targetEdge };
      const converted = await fallback(file, size, signal);
      return encodeOutputs({ bytes: converted, file }, previewOptions, signal);
    }
  });

  return {
    exif,
    thumbnail,
    ...(preview ? { preview } : {}),
  };
}
