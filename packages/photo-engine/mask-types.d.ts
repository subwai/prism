/**
 * How a shape changes the area its mask group has selected so far. A group starts with nothing
 * selected, so its first shape should add.
 */
export type MaskOp = 'add' | 'subtract' | 'intersect';

/** How one shape combines with the shapes before it. */
export interface MaskShapeCombination {
  /** Whether the shape adds to the selection, cuts from it, or keeps only the overlap. */
  op: MaskOp;
  /** True when everything outside the shape counts, instead of the inside. */
  inverted: boolean;
}

/**
 * A gradient that fades between two points, given as fractions of the size of the photo as it is
 * stored: before its crop, and before its EXIF orientation turns it upright. They can lie outside the
 * photo.
 */
export interface LinearMaskShape extends MaskShapeCombination {
  kind: 'linear';
  /** How far right the gradient has faded to nothing. */
  zeroX: number;
  /** How far down the gradient has faded to nothing. */
  zeroY: number;
  /** How far right the gradient reaches full strength. */
  fullX: number;
  /** How far down the gradient reaches full strength. */
  fullY: number;
}

/**
 * An ellipse, given by the box around it. As with `PhotoCrop`, the four edges are two of the box's
 * corners, where they lie on the photo once the box is turned by `angle`. So `bottom` can be above
 * `top` when the ellipse is turned. The edges are fractions of the photo as it is stored, before
 * its crop and its EXIF orientation, and can lie outside it.
 */
export interface RadialMaskShape extends MaskShapeCombination {
  kind: 'radial';
  /** How far down the box's own top left corner is. */
  top: number;
  /** How far right the box's own top left corner is. */
  left: number;
  /** How far down the box's own bottom right corner is. */
  bottom: number;
  /** How far right the box's own bottom right corner is. */
  right: number;
  /** How far the ellipse is turned clockwise, in degrees. */
  angle: number;
  /** How soft its edge is, from 0 to 100. */
  feather: number;
  /** Where the fade is halfway, from 0 to 100. Lightroom always writes 50, its middle. */
  midpoint: number;
}

/**
 * One round stamp of a brush. A stroke is many dabs, close enough together to overlap. Its width and
 * height are those of the photo as it is stored, before its crop and its EXIF orientation.
 */
export interface BrushDab {
  /** Its center, as a fraction of the photo's width. */
  centerX: number;
  /** Its center, as a fraction of the photo's height. */
  centerY: number;
  /** Its radius, as a fraction of the photo's width. */
  radius: number;
  /** How soft its edge is, from 0 (hard) to 100 (soft). */
  feather: number;
  /** How much of the density one dab lays down, from 0 to 100. Defaults to 100. */
  flow?: number;
  /** The most coverage the stroke builds up to, from 0 to 100. Defaults to 100; 0 erases. */
  density?: number;
}

/** Brush strokes. */
export interface BrushMaskShape extends MaskShapeCombination {
  kind: 'brush';
  /** Every dab, in the order it was painted. */
  dabs: BrushDab[];
}

/** Selects pixels by how bright they look, from 0 (black) to 1 (white). */
export interface LuminanceRangeMaskShape extends MaskShapeCombination {
  kind: 'luminance-range';
  /** The darkest fully selected brightness. */
  min: number;
  /** The brightest fully selected brightness. */
  max: number;
  /** How far below `min` the selection takes to fade out. */
  falloffLow: number;
  /** How far above `max` the selection takes to fade out. */
  falloffHigh: number;
}

/** Selects pixels whose color is close to the sampled ones. */
export interface ColorRangeMaskShape extends MaskShapeCombination {
  kind: 'color-range';
  /**
   * The sampled colors, as Lightroom writes them in `crs:PointModels`. They are taken as CIE Lab:
   * lightness, green to red, and blue to yellow, from 0 for the least in this photo to 1 for the most.
   */
  samples: [number, number, number][];
  /** How far from the samples a color may be, from 0 to 1. */
  amount: number;
}

/** One shape of a mask group. */
export type MaskShape =
  | LinearMaskShape
  | RadialMaskShape
  | BrushMaskShape
  | LuminanceRangeMaskShape
  | ColorRangeMaskShape;

/**
 * The sliders of a mask group, on the same scales as those for the whole photo. One that is left out
 * is 0, which changes nothing.
 */
export interface LocalAdjustments {
  /** How much brighter the area is, in stops. Lightroom's slider goes from -4 to 4. */
  exposure?: number;
  /** Contrast, from -100 to 100. */
  contrast?: number;
  /** Highlights, from -100 to 100. */
  highlights?: number;
  /** Shadows, from -100 to 100. */
  shadows?: number;
  /** Whites, from -100 to 100. */
  whites?: number;
  /** Blacks, from -100 to 100. */
  blacks?: number;
  /** Shifts the colors from -100, cooler, to 100, warmer. */
  temperature?: number;
  /** Shifts the colors from -100, greener, to 100, more magenta. */
  tint?: number;
  /** Saturation, from -100 to 100. */
  saturation?: number;
  /** Makes detail in the middle tones stand out, or softens it when negative. */
  clarity?: number;
  /** Accepted, but not applied. */
  luminanceNoise?: number;
  /** Accepted, but not applied. */
  sharpness?: number;
}

/** One Lightroom mask: an area built from shapes, and the sliders applied to it. */
export interface MaskGroup {
  /** Whether the group applies. */
  enabled: boolean;
  /** True when the finished selection is turned inside out. */
  inverted: boolean;
  /** How much its sliders are multiplied by, from 0 to 2. They still stop at their ends. */
  amount: number;
  /** The shapes, in the order they combine. Without any, the group changes nothing. */
  shapes: MaskShape[];
  /** The sliders applied to the selected area. */
  adjustments: LocalAdjustments;
}
