/** What a rendered photo is encoded as. */
export type RenderedPhotoType = 'image/webp' | 'image/jpeg';

/**
 * The part of a photo to keep, as Lightroom records it in `crs:CropTop` and its siblings.
 *
 * Lightroom turns the crop's frame, not the photo. The four edges are two corners: `left, top` is
 * the frame's own top left corner and `right, bottom` its bottom right one, where they lie on the
 * photo once the frame is turned by `angle`. The result is the frame turned back upright.
 *
 * The edges are fractions of the upright photo, from 0 at its top left to 1 at its bottom right,
 * after its EXIF orientation is applied.
 */
export interface PhotoCrop {
  /** How far down the frame's top left corner is, from 0 to 1. */
  top: number;
  /** How far right the frame's top left corner is, from 0 to 1. */
  left: number;
  /** How far down the frame's bottom right corner is, from 0 to 1. */
  bottom: number;
  /** How far right the frame's bottom right corner is, from 0 to 1. */
  right: number;
  /** How far the frame is turned clockwise, in degrees from -45 to 45. The photo seems to turn the other way. */
  angle: number;
}

/** How to render a photo. */
export interface RenderPhotoOptions {
  /**
   * Decodes a RAW photo at half its width and height, in about a third of the time. Other photos
   * ignore it. Defaults to `false`.
   */
  halfSize?: boolean;
  /** The part of the photo to keep. Defaults to all of it. */
  crop?: PhotoCrop;
  /** The most pixels the longer edge may have, after the crop. A smaller photo isn't enlarged. */
  maxEdge?: number;
  /** What to encode the photo as. A WebP can't have an edge over 16,383 pixels. */
  type: RenderedPhotoType;
  /** The encoder's quality, a whole number from 1 to 100. Defaults to 90. */
  quality?: number;
}

/** A photo rendered upright in Display P3 and tagged with its ICC profile. */
export interface RenderedPhoto {
  /** The encoded image. */
  data: Buffer;
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
  /** What `data` is encoded as. */
  type: RenderedPhotoType;
}

/**
 * Extracts the largest JPEG the camera embedded in a RAW photo, or `null` when it has none. The JPEG
 * keeps the camera's own look, and its EXIF orientation says how to turn it upright. Rejects when
 * `rawBytes` are not a RAW photo LibRaw can read.
 */
export function extractRawPreview(rawBytes: Buffer): Promise<Buffer | null>;

/**
 * Renders the RAW, JPEG, TIFF or PNG photo in `inputBytes`: turns it upright by its EXIF
 * orientation, crops and straightens it, shrinks it, and encodes it in Display P3. Transparent
 * parts turn white. Rejects when the photo can't be decoded or an option is out of range.
 *
 * `inputBytes` must not change until the promise settles, as they are read on another thread.
 */
export function renderPhoto(
  inputBytes: Buffer,
  options: RenderPhotoOptions,
): Promise<RenderedPhoto>;
