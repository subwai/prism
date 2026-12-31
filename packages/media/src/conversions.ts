import { DECODING } from '#decoding';
import { convertHeif } from '#heif';
import { isOpaque } from '#opacity';
import { generatePreview } from '#previews';
import type { ActiveAdjustments } from '#rendering/active-adjustments';
import { needsEngine, type PhotoToRender, renderWithEngine } from '#rendering/render-with-engine';
import type { DecodeSlot } from '#thumbnails/generate-thumbnail';
import { RENDER_PIPELINE_VERSION, type ThumbnailSource } from '#thumbnails/thumbnail-key';
import { isHeif, needsConversion } from '@prism/shared';
import { LRUCache } from 'lru-cache';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

const QUALITY = 90;
// A dozen or so 12-megapixel photos, enough to go back and forth between them.
const REMEMBERED_BYTES = 64 * 1024 * 1024;

/** A photo the window can show, and its media type. */
export interface ConvertedPhoto {
  data: Uint8Array;
  type: 'image/jpeg' | 'image/png' | 'image/webp';
}

/**
 * How large a photo is converted: a `preview` fills a screen and is quick to make, and `full` has
 * every pixel, for zooming in.
 */
export type ConversionSize = 'full' | 'preview';

/** How to convert a photo to its full size. */
export interface ConvertPhotoOptions {
  /** The edits to show; `null` or left out without any. */
  adjustments?: ActiveAdjustments | null;
  signal: AbortSignal;
  /** Waits for a decode slot once the photo is read; without one, the decode runs at once. */
  decodeSlot?: DecodeSlot;
}

/**
 * A full-size image of a photo that sharp decodes though Chromium does not, as it does a TIFF.
 * It is turned upright, as the converted photo keeps no orientation, and is a PNG if it is
 * transparent, which a JPEG cannot be. Many TIFFs have an alpha channel that hides nothing,
 * so they are JPEGs too. It is in Display P3, which clips far less of a wide-gamut scan, such as
 * an Adobe RGB one, than sRGB does; see `shrinkToThumbnail`.
 */
async function convertWithSharp(bytes: Uint8Array, signal: AbortSignal): Promise<ConvertedPhoto> {
  const transparent = !(await isOpaque(sharp(bytes, DECODING)));
  signal.throwIfAborted();
  const image = sharp(bytes, DECODING).autoOrient().withIccProfile('p3');
  return transparent
    ? { data: await image.png().toBuffer(), type: 'image/png' }
    : { data: await image.jpeg({ quality: QUALITY }).toBuffer(), type: 'image/jpeg' };
}

/** A full-size image of a photo already read, with its edits. */
async function convertBytes(photo: PhotoToRender, signal: AbortSignal): Promise<ConvertedPhoto> {
  if (!needsEngine(photo)) {
    return convertWithSharp(photo.bytes, signal);
  }
  const { data, type } = await renderWithEngine(photo, { quality: QUALITY, type: 'image/jpeg' });
  return { data, type };
}

/**
 * A full-size image of the photo `file` that the window can show, with the photo's edits. It is
 * not kept; see `convertedPhoto`.
 */
export async function convertPhoto(
  file: string,
  { adjustments, signal, decodeSlot = (decode) => decode() }: ConvertPhotoOptions,
): Promise<ConvertedPhoto> {
  signal.throwIfAborted();
  if (isHeif(file)) {
    return decodeSlot(async () => ({ data: await convertHeif(file, signal), type: 'image/jpeg' }));
  }
  // The file is read whole once rather than handed to a decoder by its path: libvips reads a file
  // a few kilobytes at a time, each a round trip to a network share; see `generateThumbnail`.
  const bytes = await readFile(file, { signal });
  return decodeSlot(async () => {
    signal.throwIfAborted();
    const converted = await convertBytes({ adjustments, bytes, file }, signal);
    signal.throwIfAborted();
    return converted;
  });
}

/**
 * Runs a conversion under `key` when its turn comes, sharing it with others asking for the same
 * photo meanwhile, as the library worker orders its work.
 */
export type ConversionRunner = (
  key: string,
  work: (signal: AbortSignal) => Promise<ConvertedPhoto>,
) => Promise<ConvertedPhoto>;

/**
 * Conversions of the photos the viewer opens that the window cannot read itself; see
 * `needsConversion`. They are kept in memory rather than on disk, where they would crowd
 * thumbnails out of the cache's budget: a session converts each photo it opens once, until the
 * ones opened longest ago make room for new ones.
 */
export interface Conversions {
  /** Photos converted, by the file as it was, its edits and the size it was converted to. */
  readonly photos: LRUCache<string, ConvertedPhoto>;
  /** Runs each conversion in its turn. */
  readonly run: ConversionRunner;
}

/** Conversions that `run` runs in their turn. */
export function conversions(run: ConversionRunner): Conversions {
  return {
    photos: new LRUCache({
      maxSize: REMEMBERED_BYTES,
      sizeCalculation: (photo) => Math.max(1, photo.data.byteLength),
    }),
    run,
  };
}

/** Converts `source` to `size`, with its edits. */
async function convertTo(
  size: ConversionSize,
  { adjustments, file }: ThumbnailSource,
  signal: AbortSignal,
): Promise<ConvertedPhoto> {
  if (size === 'full') {
    return convertPhoto(file, { adjustments, signal });
  }
  const { data, type } = await generatePreview(file, { adjustments, signal });
  return { data, type };
}

/** The conversion of `source` to `size`, made again if the photo or its edits changed since. */
export function convertedPhoto(
  { photos, run }: Conversions,
  source: ThumbnailSource,
  size: ConversionSize,
): Promise<ConvertedPhoto> {
  const { adjustments, file, info } = source;
  if (!needsConversion(file, adjustments?.hash)) {
    return Promise.reject(new Error('The window shows this photo without converting it.'));
  }
  const edits = adjustments ? [adjustments.hash, RENDER_PIPELINE_VERSION] : [];
  const key = JSON.stringify([file, info.size, info.mtimeMs, size, ...edits]);
  const known = photos.get(key);
  if (known) {
    return Promise.resolve(known);
  }
  return run(key, async (signal) => {
    const photo = await convertTo(size, source, signal);
    photos.set(key, photo);
    return photo;
  });
}
