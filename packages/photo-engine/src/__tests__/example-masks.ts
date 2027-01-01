import { ADDED, maskGroup } from './render-masks';
import type { BrushDab, MaskGroup, MaskShape } from '@prism/photo-engine';

const DIAGONAL: MaskShape = {
  ...ADDED,
  fullX: 0.8,
  fullY: 0.7,
  kind: 'linear',
  zeroX: 0.2,
  zeroY: 0.1,
};
const ELLIPSE: MaskShape = {
  ...ADDED,
  angle: 0,
  bottom: 0.9,
  feather: 60,
  kind: 'radial',
  left: 0.1,
  midpoint: 50,
  right: 0.7,
  top: 0.2,
};
const TURNED_ELLIPSE: MaskShape = {
  ...ELLIPSE,
  angle: 35,
  bottom: 0.75,
  feather: 30,
  midpoint: 30,
  right: 0.95,
  top: 0.15,
};
const MIDDLE_TONES: MaskShape = {
  ...ADDED,
  falloffHigh: 0.2,
  falloffLow: 0.1,
  kind: 'luminance-range',
  max: 0.7,
  min: 0.35,
};
const TWO_COLORS: MaskShape = {
  ...ADDED,
  amount: 0.6,
  kind: 'color-range',
  samples: [
    [0.5, 0.8, 0.6],
    [0.3, 0.2, 0.3],
  ],
};

/** A wavy stroke across the photo of 120 dabs, a fraction `down` from its top. */
function stroke(down: number, settings: Omit<BrushDab, 'centerX' | 'centerY'>): BrushDab[] {
  return Array.from({ length: 120 }, (_none, index) => ({
    centerX: index / 119,
    centerY: down + 0.08 * Math.sin(index / 9),
    ...settings,
  }));
}

/** Strokes over each other: hard and soft, strong and weak, and one that erases. */
const STROKES: MaskShape = {
  ...ADDED,
  dabs: [
    ...stroke(0.3, { feather: 0, radius: 0.08 }),
    ...stroke(0.4, { density: 60, feather: 100, flow: 30, radius: 0.15 }),
    ...stroke(0.35, { density: 0, feather: 50, flow: 70, radius: 0.04 }),
    ...stroke(0.7, { density: 80, feather: 70, flow: 8, radius: 0.1 }),
  ],
  kind: 'brush',
};

const ALL_TONE_SLIDERS = {
  blacks: -30,
  contrast: 40,
  exposure: 0.8,
  highlights: -60,
  shadows: 50,
  whites: 20,
};
const ALL_SLIDERS = {
  ...ALL_TONE_SLIDERS,
  clarity: 60,
  saturation: 40,
  temperature: 30,
  tint: -20,
};

/**
 * Masks with each shape, each way to combine them and each slider. All change more than 5% of a photo, so
 * one that did nothing would show when two renders are compared.
 */
export const EXAMPLE_MASKS: Record<string, MaskGroup[]> = {
  'a brush with dabs that are far too large': [
    maskGroup([{ ...STROKES, dabs: stroke(0.5, { feather: 80, flow: 1, radius: 3 }) }]),
  ],
  'a brush without dabs': [maskGroup([{ ...STROKES, dabs: [], inverted: true }])],
  'a color range': [maskGroup([TWO_COLORS])],
  'a color range after a group that changed the colors': [
    maskGroup([DIAGONAL], { adjustments: { exposure: 2, saturation: -60 } }),
    maskGroup([TWO_COLORS]),
  ],
  'a linear gradient': [maskGroup([DIAGONAL])],
  'a luminance range': [maskGroup([MIDDLE_TONES])],
  'a radial gradient': [maskGroup([ELLIPSE])],
  'a radial gradient without a size': [
    maskGroup([{ ...ELLIPSE, bottom: 0.5, left: 0.5, right: 0.5, top: 0.5 }], { inverted: true }),
  ],
  'a selection turned inside out': [maskGroup([ELLIPSE, STROKES], { inverted: true })],
  'a turned radial gradient': [maskGroup([TURNED_ELLIPSE])],
  'a turned radial gradient inside out': [maskGroup([{ ...TURNED_ELLIPSE, inverted: true }])],
  'brush strokes': [maskGroup([STROKES])],
  'brush strokes inside out': [maskGroup([{ ...STROKES, inverted: true }])],
  clarity: [maskGroup([DIAGONAL], { adjustments: { clarity: 100 } })],
  'every slider': [maskGroup([DIAGONAL], { adjustments: ALL_SLIDERS })],
  'every slider at twice its strength': [
    maskGroup([ELLIPSE], { adjustments: ALL_SLIDERS, amount: 2 }),
  ],
  'every tone slider': [maskGroup([DIAGONAL], { adjustments: ALL_TONE_SLIDERS })],
  'negative clarity': [maskGroup([DIAGONAL], { adjustments: { clarity: -100 } })],
  'saturation alone': [maskGroup([STROKES], { adjustments: { saturation: 70 } })],
  'several groups': [
    maskGroup([STROKES], { adjustments: ALL_SLIDERS }),
    maskGroup([{ ...STROKES, dabs: stroke(0.6, { feather: 20, radius: 0.12 }) }], {
      adjustments: { exposure: -1.5 },
    }),
    maskGroup([ELLIPSE, TWO_COLORS], { adjustments: { clarity: 40, tint: 50 }, amount: 0.6 }),
    maskGroup([MIDDLE_TONES], { adjustments: { highlights: 80, shadows: -80 } }),
  ],
  'shapes that add, cut and overlap': [
    maskGroup([
      DIAGONAL,
      { ...STROKES, op: 'subtract' },
      TURNED_ELLIPSE,
      { ...MIDDLE_TONES, inverted: true, op: 'intersect' },
      { ...TWO_COLORS, op: 'subtract' },
    ]),
  ],
  'white balance': [maskGroup([ELLIPSE], { adjustments: { temperature: -60, tint: 40 } })],
};
