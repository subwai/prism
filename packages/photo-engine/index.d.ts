import type { MaskGroup } from './mask-types.d.ts';

export type * from './mask-types.d.ts';

/** What a rendered photo is encoded as. */
export type RenderedPhotoType = 'image/webp' | 'image/jpeg';

/**
 * The part of a photo to keep, as Lightroom records it in `crs:CropTop` and its siblings.
 *
 * Lightroom turns the crop's frame, not the photo. The four edges are two corners: `left, top` is
 * the frame's own top left corner and `right, bottom` its bottom right one, where they lie on the
 * photo once the frame is turned by `angle`. The result is the frame turned back upright.
 *
 * The edges are fractions of the photo as it is stored, from 0 at its top left to 1 at its bottom
 * right, before its EXIF orientation turns it upright. That is how Lightroom records them. So for a
 * photo taken with the camera turned, `left` can be the top of the photo as people see it.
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
      /** Names the light. For RAW photos; others count as taken in daylight of 5000 K. */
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

/** A point a tone curve goes through: its input and its output, from 0 for black to 255 for white. */
export type CurvePoint = [input: number, output: number];

/**
 * The sliders that shape a tone curve. Each moves its own part of the tones, from -100, darker, to
 * 100, brighter. One that is left out is 0. The splits say where the parts meet, from 0 to 100.
 */
export interface ParametricCurve {
  /** Moves the darkest tones. */
  shadows?: number;
  /** Moves the tones between the shadows and the middle. */
  darks?: number;
  /** Moves the tones between the middle and the highlights. */
  lights?: number;
  /** Moves the brightest tones. */
  highlights?: number;
  /** Where the shadows meet the darks. Defaults to 25. */
  shadowSplit?: number;
  /** Where the darks meet the lights. Defaults to 50. */
  midtoneSplit?: number;
  /** Where the lights meet the highlights. Defaults to 75. */
  highlightSplit?: number;
}

/**
 * Lightroom's tone curves. A curve is smooth, goes through all of its points, and stays level before
 * the first and after the last. One that is left out changes nothing.
 */
export interface CurvesAdjustment {
  /** The curve made with sliders. It is applied first. */
  parametric?: ParametricCurve;
  /** The curve for all three channels together, which keeps hues. */
  rgb?: CurvePoint[];
  /** The curve for red alone. */
  red?: CurvePoint[];
  /** The curve for green alone. */
  green?: CurvePoint[];
  /** The curve for blue alone. */
  blue?: CurvePoint[];
}

/** The bands of hues that have sliders of their own. Neighboring bands overlap. */
export type ColorBand =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

/** The color mixer's sliders for one band of hues, from -100 to 100. One that is left out is 0. */
export interface HslBandAdjustment {
  /** Turns the band's hue: towards the next band in `ColorBand` when positive, or the one before. */
  hue?: number;
  /** Makes the band's colors stronger, or paler when negative. -100 makes them grey. */
  saturation?: number;
  /** Makes the band's colors brighter, or darker when negative. */
  luminance?: number;
}

/**
 * Lightroom's color grading, which tints the dark, middle and bright tones. Its older form, split
 * toning, is the same without the midtones. Hues are in degrees: 0 is red, 120 green and 240 blue.
 */
export interface ColorGradingAdjustment {
  /** The hue of the tint in the shadows. */
  shadowHue?: number;
  /** How strong the tint in the shadows is, from 0 to 100. */
  shadowSat?: number;
  /** How much brighter the shadows are, from -100 to 100. */
  shadowLum?: number;
  /** The hue of the tint in the midtones. */
  midtoneHue?: number;
  /** How strong the tint in the midtones is, from 0 to 100. */
  midtoneSat?: number;
  /** How much brighter the midtones are, from -100 to 100. */
  midtoneLum?: number;
  /** The hue of the tint in the highlights. */
  highlightHue?: number;
  /** How strong the tint in the highlights is, from 0 to 100. */
  highlightSat?: number;
  /** How much brighter the highlights are, from -100 to 100. */
  highlightLum?: number;
  /** Counts more tones as highlights, up to 100, or as shadows, down to -100. Defaults to 0. */
  balance?: number;
  /** How far the three ranges fade into each other, from 0 to 100. Defaults to 50. */
  blending?: number;
}

/**
 * Lightroom's color settings. Sliders go from -100 to 100, and settings past the end count as the
 * end. One that is left out is 0, which changes nothing.
 */
export interface ColorAdjustment {
  /** Makes pale colors stronger, or paler when negative, and changes strong colors and skin less. */
  vibrance?: number;
  /** Makes all colors stronger, or paler when negative. -100 makes the photo grey. */
  saturation?: number;
  /** Shows the photo in black and white. `vibrance`, `saturation` and `hsl` then do nothing. */
  convertToGrayscale?: boolean;
  /** The color mixer: sliders for each band of hues. */
  hsl?: Partial<Record<ColorBand, HslBandAdjustment>>;
  /** How bright each band of hues becomes in black and white. Does nothing for a photo in color. */
  grayMixer?: Partial<Record<ColorBand, number>>;
  /** Tints for the dark, middle and bright tones, in color and in black and white. */
  colorGrading?: ColorGradingAdjustment;
}

/** Lightroom's vignette, which follows the frame of the cropped photo. */
export interface VignetteAdjustment {
  /** Darkens the corners, down to -100, or brightens them, up to 100. Defaults to 0, no vignette. */
  amount?: number;
  /** How far from the center it begins, from 0 to 100. Defaults to 50. */
  midpoint?: number;
  /**
   * Its shape: from -100, nearly a rectangle, over 0, an ellipse as wide and tall as the photo, to
   * 100, a circle. Defaults to 0.
   */
  roundness?: number;
  /** How soft its edge is, from 0 to 100. Defaults to 50. */
  feather?: number;
  /** How much a dark vignette spares bright areas, from 0 to 100. Defaults to 0. */
  highlights?: number;
}

/**
 * What runs a photo's edits:
 * - `auto`: the graphics card where there is one that can, or else the processor;
 * - `gpu`: the graphics card, or the render fails, for tests and measurements;
 * - `cpu`: the processor. Nothing even looks for a graphics card.
 *
 * Both give the same colors. `auto` leaves a photo or brush strokes too large for the card's memory to the
 * processor, and `gpu` rejects them.
 */
export type RenderAcceleration = 'auto' | 'gpu' | 'cpu';

/** How to render a photo. */
export interface RenderPhotoOptions {
  /**
   * Develops a RAW photo at half its width and height, for a small image. That takes less time and
   * memory. Other photos ignore it. Defaults to `false`.
   */
  halfSize?: boolean;
  /** What light the photo was taken in. Defaults to `'as-shot'`. */
  whiteBalance?: WhiteBalanceAdjustment;
  /** How bright the photo's tones are. Defaults to leaving them as they are. */
  tone?: ToneAdjustment;
  /** The tone curves. Defaults to none. */
  curves?: CurvesAdjustment;
  /** How its colors are changed. Defaults to leaving them as they are. */
  color?: ColorAdjustment;
  /** Sliders for parts of the photo, applied in order. Defaults to none. */
  masks?: MaskGroup[];
  /** The part of the photo to keep. Defaults to all of it. */
  crop?: PhotoCrop;
  /** Darker or brighter corners, after the crop. Defaults to none. */
  vignette?: VignetteAdjustment;
  /** The most pixels the longer edge may have, after the crop. A smaller photo isn't enlarged. */
  maxEdge?: number;
  /** What to encode the photo as. A WebP can't have an edge over 16,383 pixels. */
  type: RenderedPhotoType;
  /** The encoder's quality, a whole number from 1 to 100. Defaults to 90. */
  quality?: number;
  /** What runs the edits. Defaults to `auto`. */
  acceleration?: RenderAcceleration;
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

/** The graphics card renders can use. All but `available` and `reason` are left out without one. */
export interface GpuStatus {
  /** Whether renders can use a graphics card. One imitated in software doesn't count. */
  available: boolean;
  /** Why they can't. */
  reason?: string;
  /** How the system reaches the card. */
  backend?: 'dx12' | 'metal' | 'vulkan';
  /** The card's name, such as `Apple M3`. */
  adapterName?: string;
  /** The largest buffer a render can make on the card, in bytes. */
  maxBufferSize?: number;
  /** The largest part of a buffer a program on the card can use, in bytes. */
  maxStorageBufferBindingSize?: number;
}

/**
 * Says whether renders can use a graphics card. The first call in a process starts the card, which
 * takes a moment, so don't make the user wait for it.
 */
export function gpuStatus(): Promise<GpuStatus>;

/**
 * Extracts the largest JPEG the camera embedded in a RAW photo, or `null` when it has none. The JPEG
 * keeps the camera's own look, and its EXIF orientation says how to turn it upright. Rejects when
 * `rawBytes` are not a RAW photo LibRaw can read.
 */
export function extractRawPreview(rawBytes: Buffer): Promise<Buffer | null>;

/**
 * Renders the RAW, JPEG, TIFF or PNG photo in `inputBytes`: adjusts its white balance, tone and colors,
 * applies its masks, crops and straightens it, shrinks it, adds its vignette and color grading, turns
 * it upright by its EXIF orientation, and encodes it in Display P3. Transparent parts turn white.
 * Rejects when the photo can't be decoded or an option is out of range.
 *
 * `inputBytes` must not change until the promise settles, as they are read on another thread.
 */
export function renderPhoto(
  inputBytes: Buffer,
  options: RenderPhotoOptions,
): Promise<RenderedPhoto>;
