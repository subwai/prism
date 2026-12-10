import { readPhotoExifFromBytes } from '#exif';
import { heifThumbnail } from '#heif';
import { mediaKind } from '#kinds';
import {
  generatePreviewFromBuffer,
  PREVIEW_MAX_EDGE,
  type PreviewOptions,
  type ScreenPreview,
} from '#previews';
import {
  type DecodeSlot,
  encodeThumbnailBuffer,
  type StillImageReader,
} from '#thumbnails/generate-thumbnail';
import { THUMBNAIL_EDGE } from '#thumbnails/thumbnail-key';
import { isHeif, type PhotoExif } from '@prism/shared';
import { readFile } from 'node:fs/promises';

/** Options for reading a photo's EXIF details, thumbnail, and optional preview in one read. */
export interface ReadPhotoOnceOptions {
  /** Aborts reading or decoding when cancelled. */
  signal: AbortSignal;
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

/** Encodes thumbnail and optional preview from one already-decodable image buffer. */
async function encodeOutputs(
  input: Uint8Array,
  previewOptions: PreviewOptions | undefined,
  signal: AbortSignal,
): Promise<{ thumbnail: Uint8Array; preview?: ScreenPreview }> {
  signal.throwIfAborted();
  const thumbnail = await encodeThumbnailBuffer(input);
  signal.throwIfAborted();
  if (!previewOptions) {
    return { thumbnail };
  }
  const preview = await generatePreviewFromBuffer(input, { ...previewOptions, signal });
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
  const { signal, stillImage, decodeSlot = (decode) => decode() } = options;
  const previewOptions = previewOptionsOf(options.preview);
  const targetEdge = previewOptions ? (previewOptions.maxEdge ?? PREVIEW_MAX_EDGE) : THUMBNAIL_EDGE;

  signal.throwIfAborted();
  const bytes = await readFile(file, { signal });
  signal.throwIfAborted();
  const exif = await readPhotoExifFromBytes(file, bytes);
  signal.throwIfAborted();

  const { thumbnail, preview } = await decodeSlot(async () => {
    signal.throwIfAborted();
    if (stillImage) {
      const rendered = await stillImage(file, { height: targetEdge, width: targetEdge }, signal);
      return encodeOutputs(rendered, previewOptions, signal);
    }
    try {
      return await encodeOutputs(bytes, previewOptions, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!isHeif(file)) {
        throw error;
      }
      // Prebuilt Sharp binaries omit HEVC decoding on macOS and Windows; fall back to the
      // platform's HEIF decoder while still reading directly from `bytes` where libheif is bundled.
      const converted = await heifThumbnail(
        file,
        { height: targetEdge, width: targetEdge },
        signal,
      );
      return encodeOutputs(converted, previewOptions, signal);
    }
  });

  return {
    exif,
    thumbnail,
    ...(preview ? { preview } : {}),
  };
}
