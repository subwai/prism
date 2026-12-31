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

/**
 * What light a photo was taken in, which the photo then shows as white. Settings past the end of
 * Lightroom's sliders count as their end.
 */
export type WhiteBalanceAdjustment =
  | {
      /** Keeps the white balance the camera chose, or the colors a JPEG, TIFF or PNG already has. */
      kind: 'as-shot';
    }
  | {
      /** Names the light. For RAW photos; others count as taken in daylight. */
      kind: 'absolute';
      /** The light's color temperature in kelvin, from 2000 to 50,000. Higher makes the photo warmer. */
      temperature: number;
      /** From -150, which makes the photo greener, to 150, which adds magenta. */
      tint: number;
    }
  | {
      /** Shifts the colors a photo has. For JPEG, TIFF and PNG photos. */
      kind: 'relative';
      /** From -100, cooler, to 100, warmer. */
      temperature: number;
      /** From -100, greener, to 100, more magenta. */
      tint: number;
    };

/**
 * Lightroom's basic tone sliders. Each goes from -100 to 100 but exposure, and settings past the end
 * count as the end. One that is left out is 0, which changes nothing.
 */
export interface ToneAdjustment {
  /** How much brighter the photo is, in stops from -5 to 5. Each stop doubles the light. */
  exposure?: number;
  /** Moves dark and bright tones apart, or together when negative. */
  contrast?: number;
  /** Brightens the bright areas, or brings back their detail when negative. */
  highlights?: number;
  /** Brightens the dark areas, or darkens them when negative. */
  shadows?: number;
  /** Moves the very brightest tones. */
  whites?: number;
  /** Moves the very darkest tones. */
  blacks?: number;
}

/** How to render a photo. */
export interface RenderPhotoOptions {
  /**
   * Decodes a RAW photo at half its width and height, in about a third of the time. Other photos
   * ignore it. Defaults to `false`.
   */
  halfSize?: boolean;
  /** What light the photo was taken in. Defaults to `'as-shot'`. */
  whiteBalance?: WhiteBalanceAdjustment;
  /** How bright the photo's tones are. Defaults to leaving them as they are. */
  tone?: ToneAdjustment;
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
 * orientation, adjusts its white balance and tone, crops and straightens it, shrinks it, and encodes
 * it in Display P3. Transparent parts turn white. Rejects when the photo can't be decoded or an option is out of range.
 *
 * `inputBytes` must not change until the promise settles, as they are read on another thread.
 */
export function renderPhoto(
  inputBytes: Buffer,
  options: RenderPhotoOptions,
): Promise<RenderedPhoto>;
