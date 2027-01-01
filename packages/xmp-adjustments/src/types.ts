import type { MaskGroup } from '#mask-types';

/** Where a photo's adjustments came from. */
export type AdjustmentsSource = 'sidecar' | 'embedded' | 'none';

/** The eight color bands Adobe Camera Raw uses for HSL and B&W mixing. */
export type ColorBand =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

/** Named Lightroom feature present in XMP that Prism cannot reproduce. */
export type UnsupportedAdjustment =
  | 'ai-mask'
  | 'denoise-ai'
  | 'healing'
  | 'lens-profile'
  | 'red-eye'
  | 'transform';

/**
 * Normalized crop rectangle and straighten angle on the photo as it is stored, before its
 * EXIF orientation turns it upright.
 *
 * The edges are the crop's own top left and bottom right corners as they lie on the photo once the
 * crop is turned, so on a tall, strongly turned crop `left` can be greater than `right`.
 */
export interface CropAdjustment {
  /** Top edge as a fraction from 0 to 1. */
  top: number;
  /** Left edge as a fraction from 0 to 1. */
  left: number;
  /** Bottom edge as a fraction from 0 to 1. */
  bottom: number;
  /** Right edge as a fraction from 0 to 1. */
  right: number;
  /** Straighten rotation in degrees, clockwise positive (matches `crs:CropAngle`). */
  angle: number;
}

/** Normalized white balance adjustment. */
export type WhiteBalanceAdjustment =
  | {
      /** Keep the camera's as-shot white balance. */
      kind: 'as-shot';
    }
  | {
      /** Absolute white balance used for RAW photos. */
      kind: 'absolute';
      /** Color temperature in Kelvin. */
      temperature: number;
      /** Green-magenta tint, typically -150 to +150. */
      tint: number;
    }
  | {
      /** Relative white balance shift used for JPEG and TIFF photos. */
      kind: 'relative';
      /** Incremental temperature shift, typically -100 to +100. */
      temperature: number;
      /** Incremental tint shift, typically -100 to +100. */
      tint: number;
    };

/** Basic tone sliders normalized to Process Version 2012+ scales. */
export interface ToneAdjustment {
  /** Exposure in EV stops, typically -5 to +5. */
  exposure?: number;
  /** Contrast, -100 to +100. */
  contrast?: number;
  /** Highlights recovery, -100 to +100. */
  highlights?: number;
  /** Shadows recovery, -100 to +100. */
  shadows?: number;
  /** Whites clipping adjustment, -100 to +100. */
  whites?: number;
  /** Blacks clipping adjustment, -100 to +100. */
  blacks?: number;
}

/** Parametric tone curve sliders and region split points. */
export interface ParametricCurve {
  /** Shadows region slider, -100 to +100. */
  shadows?: number;
  /** Darks region slider, -100 to +100. */
  darks?: number;
  /** Lights region slider, -100 to +100. */
  lights?: number;
  /** Highlights region slider, -100 to +100. */
  highlights?: number;
  /** Split point between shadows and darks (default 25). */
  shadowSplit?: number;
  /** Split point between darks and lights (default 50). */
  midtoneSplit?: number;
  /** Split point between lights and highlights (default 75). */
  highlightSplit?: number;
}

/** A single control point `[input, output]` on a 0..255 tone curve. */
export type CurvePoint = [number, number];

/** Parametric and point tone curves. */
export interface CurvesAdjustment {
  /** Parametric curve region adjustments. */
  parametric?: ParametricCurve;
  /** Master RGB point curve (`ToneCurvePV2012`). */
  rgb?: CurvePoint[];
  /** Red channel point curve (`ToneCurvePV2012Red`). */
  red?: CurvePoint[];
  /** Green channel point curve (`ToneCurvePV2012Green`). */
  green?: CurvePoint[];
  /** Blue channel point curve (`ToneCurvePV2012Blue`). */
  blue?: CurvePoint[];
}

/** Hue, saturation, and luminance shifts for one color band (-100 to +100). */
export interface HslBandAdjustment {
  /** Hue shift for this band, -100 to +100. */
  hue?: number;
  /** Saturation shift for this band, -100 to +100. */
  saturation?: number;
  /** Luminance shift for this band, -100 to +100. */
  luminance?: number;
}

/** Three-way color grading and legacy split toning settings. */
export interface ColorGradingAdjustment {
  /** Shadow tint hue, 0 to 360. */
  shadowHue?: number;
  /** Shadow tint saturation, 0 to 100. */
  shadowSat?: number;
  /** Shadow luminance shift, -100 to +100. */
  shadowLum?: number;
  /** Midtone tint hue, 0 to 360. */
  midtoneHue?: number;
  /** Midtone tint saturation, 0 to 100. */
  midtoneSat?: number;
  /** Midtone luminance shift, -100 to +100. */
  midtoneLum?: number;
  /** Highlight tint hue, 0 to 360. */
  highlightHue?: number;
  /** Highlight tint saturation, 0 to 100. */
  highlightSat?: number;
  /** Highlight luminance shift, -100 to +100. */
  highlightLum?: number;
  /** Balance between shadows and highlights, -100 to +100 (default 0). */
  balance?: number;
  /** Blending across tonal ranges, 0 to 100 (default 50). */
  blending?: number;
}

/** Color, B&W mixer, and color grading adjustments. */
export interface ColorAdjustment {
  /** Vibrance, -100 to +100. */
  vibrance?: number;
  /** Saturation, -100 to +100. */
  saturation?: number;
  /** True when the photo is converted to black and white. */
  convertToGrayscale?: boolean;
  /** Per-band hue, saturation, and luminance shifts. */
  hsl?: Partial<Record<ColorBand, HslBandAdjustment>>;
  /** Per-band black-and-white channel weights (-100 to +100). */
  grayMixer?: Partial<Record<ColorBand, number>>;
  /** Three-way color grading or legacy split toning. */
  colorGrading?: ColorGradingAdjustment;
}

/** Post-crop vignette settings. */
export interface VignetteAdjustment {
  /** Vignette strength, -100 (darken) to +100 (lighten). */
  amount?: number;
  /** Distance from center where the vignette begins, 0 to 100 (default 50). */
  midpoint?: number;
  /** Shape from rectangular (-100) to circular (+100, default 0). */
  roundness?: number;
  /** Edge softness, 0 to 100 (default 50). */
  feather?: number;
  /** Highlight preservation in darkened corners, 0 to 100 (default 0). */
  highlights?: number;
}

/** The stars a photo can be rated, from one to five. */
export type Rating = 1 | 2 | 3 | 4 | 5;

/** What the XMP says of the photo besides how to show it. */
export interface PhotoMetadata {
  /** The stars in `xmp:Rating`. Left out for 0, not rated, and for -1, Adobe's "rejected". */
  rating?: Rating;
  /** The keywords in `dc:subject`, each once, in the order they are listed. */
  keywords?: string[];
}

/** Normalized Lightroom non-destructive develop settings parsed from XMP. */
export interface PhotoAdjustments {
  /** Schema version for forward-compatible serialization. */
  schemaVersion: 1;
  /** Adobe Camera Raw process version string, such as `"15.4"` or `"6.7"`. */
  processVersion?: string;
  /** True when the XMP declares develop settings or carries active visual adjustments. */
  hasSettings: boolean;
  /** True when edits are already baked into pixel data (ignore to avoid double-applying). */
  alreadyApplied?: boolean;
  /** Crop rectangle and straighten rotation. */
  crop?: CropAdjustment;
  /** White balance override. */
  whiteBalance?: WhiteBalanceAdjustment;
  /** Basic tonal adjustments. */
  tone?: ToneAdjustment;
  /** Parametric and point tone curves. */
  curves?: CurvesAdjustment;
  /** Color, grayscale, HSL, and color grading adjustments. */
  color?: ColorAdjustment;
  /** Post-crop vignette. */
  vignette?: VignetteAdjustment;
  /** Local adjustments, each limited to a masked area. */
  masks?: MaskGroup[];
  /** Named features present in the XMP that Prism cannot reproduce yet. */
  unsupported?: UnsupportedAdjustment[];
  /** The rating and keywords, which change no pixel, so they are no part of the hash. */
  metadata?: PhotoMetadata;
}

/** Options controlling how XMP text is interpreted. */
export interface ParseXmpOptions {
  /**
   * Where the XMP came from. Defaults to `'embedded'`, where `crs:AlreadyApplied="True"`
   * suppresses visual adjustments so edits baked into exported JPEGs/TIFFs are never
   * double-applied. Pass `'sidecar'` when reading a sidecar override.
   */
  source?: Exclude<AdjustmentsSource, 'none'>;
}

/** Result of parsing an XMP packet or sidecar file. */
export interface ParsedAdjustments {
  /** Normalized adjustments object (neutral fields omitted). */
  adjustments: PhotoAdjustments;
  /** Deterministic 32-char SHA-256 hex digest of active visual adjustments, or `null` when none apply. */
  adjustmentsHash: string | null;
}
