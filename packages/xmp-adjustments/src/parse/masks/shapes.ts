import type { MaskShape, MaskShapeCombination } from '#mask-types';
import { decodeBrushDabs } from '#parse/masks/brush-dabs';
import {
  type RangeSettings,
  readActiveMasks,
  readMaskType,
  readRangeSettings,
} from '#parse/masks/corrections';
import {
  CRS_NAMESPACE,
  parseFiniteNumber,
  readCrsBoolean,
  readCrsNumber,
  readCrsText,
  readPropertyElement,
  readRdfContainerItems,
  roundToMillionths,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const DEFAULT_RADIAL_FEATHER = 50;
const DEFAULT_RADIAL_MIDPOINT = 50;
const DEFAULT_COLOR_AMOUNT = 0.5;
const DEFAULT_LUMINANCE_SMOOTHNESS = 0.5;

/**
 * How far the selection fades out at full smoothness in older luminance ranges. Adobe doesn't
 * document it, so this is an estimate, to be checked against Lightroom's own exports.
 */
const FALLOFF_AT_FULL_SMOOTHNESS = 0.2;

/**
 * Reads how a mask combines with the ones before it.
 *
 * Lightroom writes `MaskBlendMode` 0 to add and 1 to subtract. It has no mode of its own for
 * intersect: cutting away everything outside a shape leaves the overlap, so it subtracts the
 * inverted shape. Other programs write 2.
 */
export function readCombination(mask: XmlElement): MaskShapeCombination {
  const inverted = isInverted(mask);
  switch (readCrsNumber([mask], 'MaskBlendMode') ?? 0) {
    case 1: {
      return { inverted: false, op: inverted ? 'intersect' : 'subtract' };
    }
    case 2: {
      return { inverted, op: 'intersect' };
    }
    default: {
      // Older versions have no blend mode. Their eraser paints a mask with the value 0.
      const erases = (readCrsNumber([mask], 'MaskValue') ?? 1) <= 0;
      return { inverted, op: erases ? 'subtract' : 'add' };
    }
  }
}

/**
 * Tells whether a mask covers the outside of its shape.
 *
 * Older radial filters have no `MaskInverted`. They write `Flipped="false"` for the outside, which
 * was their default. Newer files hold both, always as opposites, so `Flipped` adds nothing there.
 */
function isInverted(mask: XmlElement): boolean {
  return readCrsBoolean([mask], 'MaskInverted') ?? readCrsBoolean([mask], 'Flipped') === false;
}

/** Parses one mask, or returns `undefined` when Prism can't draw it, as with AI masks. */
export function parseMaskShape(
  mask: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  switch (readMaskType(mask)) {
    case 'mask/gradient': {
      return parseLinearShape(mask, combination);
    }
    case 'mask/circulargradient': {
      return parseRadialShape(mask, combination);
    }
    case 'mask/paint': {
      return parseSingleStroke(mask, combination);
    }
    case 'mask/aggregate': {
      return parseGroupedStrokes(mask, combination);
    }
    case 'mask/rangemask': {
      const range = readRangeSettings(mask);
      return range === undefined ? undefined : parseRangeShape(range, combination);
    }
    default: {
      return undefined;
    }
  }
}

/** Parses a luminance or color range, or returns `undefined` when Prism can't draw it. */
export function parseRangeShape(
  { element, kind }: RangeSettings,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const isRangeInverted = readCrsBoolean([element], 'Invert') === true;
  const rangeCombination = {
    inverted: combination.inverted !== isRangeInverted,
    op: combination.op,
  };
  switch (kind) {
    case 'luminance': {
      return parseLuminanceRange(element, rangeCombination);
    }
    case 'color': {
      return parseColorRange(element, rangeCombination);
    }
    default: {
      return undefined;
    }
  }
}

function parseLinearShape(
  mask: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const zeroX = readCrsNumber([mask], 'ZeroX');
  const zeroY = readCrsNumber([mask], 'ZeroY');
  const fullX = readCrsNumber([mask], 'FullX');
  const fullY = readCrsNumber([mask], 'FullY');
  if (zeroX === undefined || zeroY === undefined || fullX === undefined || fullY === undefined) {
    return undefined;
  }
  return { kind: 'linear', ...combination, fullX, fullY, zeroX, zeroY };
}

function parseRadialShape(
  mask: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const top = readCrsNumber([mask], 'Top');
  const left = readCrsNumber([mask], 'Left');
  const bottom = readCrsNumber([mask], 'Bottom');
  const right = readCrsNumber([mask], 'Right');
  if (top === undefined || left === undefined || bottom === undefined || right === undefined) {
    return undefined;
  }
  return {
    kind: 'radial',
    ...combination,
    angle: readCrsNumber([mask], 'Angle') ?? 0,
    bottom,
    feather: readCrsNumber([mask], 'Feather') ?? DEFAULT_RADIAL_FEATHER,
    left,
    midpoint: readCrsNumber([mask], 'Midpoint') ?? DEFAULT_RADIAL_MIDPOINT,
    right,
    top,
  };
}

/** Parses a stroke that is a mask of its own, as in versions before Lightroom Classic 11. */
function parseSingleStroke(
  stroke: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  // An eraser stroke already subtracts, so its shape is painted at full density.
  const value = readCrsNumber([stroke], 'MaskValue') ?? 1;
  const dabs = decodeBrushDabs(stroke, value > 0 ? value : 1);
  return dabs.length > 0 ? { kind: 'brush', ...combination, dabs } : undefined;
}

/** Parses the strokes of one brush. Its eraser strokes only erase what the brush painted before. */
function parseGroupedStrokes(
  brush: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const dabs = readActiveMasks(brush)
    .filter((mask) => readMaskType(mask) === 'mask/paint')
    .flatMap((stroke) => decodeBrushDabs(stroke, readCrsNumber([stroke], 'MaskValue') ?? 1));
  return dabs.length > 0 ? { kind: 'brush', ...combination, dabs } : undefined;
}

function parseLuminanceRange(
  range: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const lumRange = readCrsText([range], 'LumRange');
  if (lumRange === undefined) {
    return parseOlderLuminanceRange(range, combination);
  }

  // Four rising numbers: where the selection starts, is full, is no longer full, and ends.
  const [start, min, max, end] = parseNumberList(lumRange);
  if (start === undefined || min === undefined || max === undefined || end === undefined) {
    return undefined;
  }
  return {
    kind: 'luminance-range',
    ...combination,
    falloffHigh: roundToMillionths(end - max),
    falloffLow: roundToMillionths(min - start),
    max,
    min,
  };
}

/** Parses the form used before Lightroom Classic 11, with one smoothness for both ends. */
function parseOlderLuminanceRange(range: XmlElement, combination: MaskShapeCombination): MaskShape {
  const smoothness = readCrsNumber([range], 'LumFeather') ?? DEFAULT_LUMINANCE_SMOOTHNESS;
  const falloff = roundToMillionths(smoothness * FALLOFF_AT_FULL_SMOOTHNESS);
  return {
    kind: 'luminance-range',
    ...combination,
    falloffHigh: falloff,
    falloffLow: falloff,
    max: readCrsNumber([range], 'LumMax') ?? 1,
    min: readCrsNumber([range], 'LumMin') ?? 0,
  };
}

function parseColorRange(
  range: XmlElement,
  combination: MaskShapeCombination,
): MaskShape | undefined {
  const samples: [number, number, number][] = [];
  const pointModels = readPropertyElement([range], CRS_NAMESPACE, 'PointModels');
  for (const item of readRdfContainerItems(pointModels)) {
    // The color comes first, then where on the photo it was sampled, which rendering doesn't need.
    const [first, second, third] = parseNumberList(item.text);
    if (first !== undefined && second !== undefined && third !== undefined) {
      samples.push([first, second, third]);
    }
  }
  if (samples.length === 0) {
    return undefined;
  }
  return {
    kind: 'color-range',
    ...combination,
    amount: readCrsNumber([range], 'ColorAmount') ?? DEFAULT_COLOR_AMOUNT,
    samples,
  };
}

/** Parses numbers separated by spaces. One that can't be read stays in the list as `undefined`. */
function parseNumberList(text: string): (number | undefined)[] {
  return text
    .trim()
    .split(/\s+/u)
    .map((value) => parseFiniteNumber(value));
}
