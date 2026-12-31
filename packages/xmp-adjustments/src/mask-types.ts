/**
 * How a shape changes the area its mask group has selected so far. A group starts with nothing
 * selected, and its first shape always adds.
 */
export type MaskOp = 'add' | 'subtract' | 'intersect';

/** How one shape combines with the shapes before it. */
export interface MaskShapeCombination {
  /** Whether the shape adds to the selection, cuts from it, or keeps only the overlap. */
  op: MaskOp;
  /** True when everything outside the shape counts, instead of the inside. */
  inverted: boolean;
}

/** Linear gradient that fades between two points, given as fractions of the photo's size. */
export interface LinearMaskShape extends MaskShapeCombination {
  kind: 'linear';
  /** Horizontal position where the gradient has faded to nothing. */
  zeroX: number;
  /** Vertical position where the gradient has faded to nothing. */
  zeroY: number;
  /** Horizontal position where the gradient reaches full strength. */
  fullX: number;
  /** Vertical position where the gradient reaches full strength. */
  fullY: number;
}

/**
 * Ellipse, with edges given as fractions of the photo's size. The edges can lie outside the photo,
 * and Lightroom sometimes records `bottom` above `top` on a turned ellipse.
 */
export interface RadialMaskShape extends MaskShapeCombination {
  kind: 'radial';
  /** Top edge before the ellipse is turned. */
  top: number;
  /** Left edge before the ellipse is turned. */
  left: number;
  /** Bottom edge before the ellipse is turned. */
  bottom: number;
  /** Right edge before the ellipse is turned. */
  right: number;
  /** Rotation in degrees, as stored in `crs:Angle`. */
  angle: number;
  /** Edge softness, 0 to 100. */
  feather: number;
  /** Where the falloff is centered, 0 to 100 (Lightroom always writes 50). */
  midpoint: number;
}

/** One round stamp of a brush. A stroke is many dabs, close enough together to overlap. */
export interface BrushDab {
  /** Center as a fraction of the photo's width. */
  centerX: number;
  /** Center as a fraction of the photo's height. */
  centerY: number;
  /** Radius, in the units of `crs:Radius`. */
  radius: number;
  /** Edge softness, 0 (hard) to 100 (soft). */
  feather: number;
  /** How much of the density one dab lays down, 0 to 100. Left out at 100. */
  flow?: number;
  /** The most coverage the stroke builds up to, 0 to 100. Left out at 100; 0 erases. */
  density?: number;
}

/** Brush strokes, painted in order. */
export interface BrushMaskShape extends MaskShapeCombination {
  kind: 'brush';
  /** Every dab, in the order it was painted. */
  dabs: BrushDab[];
}

/** Selects pixels by brightness, from 0 (black) to 1 (white). */
export interface LuminanceRangeMaskShape extends MaskShapeCombination {
  kind: 'luminance-range';
  /** Darkest fully selected brightness. */
  min: number;
  /** Brightest fully selected brightness. */
  max: number;
  /** How far below `min` the selection takes to fade out. */
  falloffLow: number;
  /** How far above `max` the selection takes to fade out. */
  falloffHigh: number;
}

/** Selects pixels whose color is close to the sampled ones. */
export interface ColorRangeMaskShape extends MaskShapeCombination {
  kind: 'color-range';
  /** Sampled colors: the first three numbers of each `crs:PointModels` entry, unconverted. */
  samples: [number, number, number][];
  /** How far from the samples a color may be, 0 to 1. */
  amount: number;
}

/** One shape of a mask group. */
export type MaskShape =
  | LinearMaskShape
  | RadialMaskShape
  | BrushMaskShape
  | LuminanceRangeMaskShape
  | ColorRangeMaskShape;

/** Sliders applied inside a mask group, on the same scales as the whole-photo sliders. */
export interface LocalAdjustments {
  /** Exposure in EV stops, -4 to +4. */
  exposure?: number;
  /** Contrast, -100 to +100. */
  contrast?: number;
  /** Highlights, -100 to +100. */
  highlights?: number;
  /** Shadows, -100 to +100. */
  shadows?: number;
  /** Whites, -100 to +100. */
  whites?: number;
  /** Blacks, -100 to +100. */
  blacks?: number;
  /** Relative temperature shift, -100 to +100. */
  temperature?: number;
  /** Relative tint shift, -100 to +100. */
  tint?: number;
  /** Saturation, -100 to +100. */
  saturation?: number;
  /** Clarity, -100 to +100. */
  clarity?: number;
  /** Luminance noise reduction, -100 to +100. */
  luminanceNoise?: number;
  /** Sharpness, -100 to +100. */
  sharpness?: number;
}

/** One Lightroom mask: an area built from shapes, and the sliders applied to it. */
export interface MaskGroup {
  /** Whether the group applies. The parser leaves out groups that are switched off. */
  enabled: boolean;
  /**
   * True when the finished selection is inverted. The parser always gives false, because
   * Lightroom records an inverted mask on each of its shapes instead.
   */
  inverted: boolean;
  /** Strength of the whole group, 0 to 2 (1 is the sliders as set). */
  amount: number;
  /** Shapes in the order they combine. */
  shapes: MaskShape[];
  /** Sliders applied to the selected area. */
  adjustments: LocalAdjustments;
}
