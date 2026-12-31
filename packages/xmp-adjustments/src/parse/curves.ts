import type { CurvePoint, CurvesAdjustment, ParametricCurve } from '#types';
import {
  CRS_NAMESPACE,
  isNonZeroFinite,
  normalizeZero,
  parseFiniteNumber,
  readCrsNumber,
  readCrsText,
  readPropertyElement,
  readRdfContainerItems,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const DEFAULT_PARAMETRIC_SHADOW_SPLIT = 25;
const DEFAULT_PARAMETRIC_MIDTONE_SPLIT = 50;
const DEFAULT_PARAMETRIC_HIGHLIGHT_SPLIT = 75;

const TONE_CURVE_PRESETS: Readonly<Record<string, readonly CurvePoint[]>> = {
  'medium contrast': [
    [0, 0],
    [32, 22],
    [64, 56],
    [128, 128],
    [192, 196],
    [255, 255],
  ],
  'strong contrast': [
    [0, 0],
    [32, 16],
    [64, 50],
    [128, 128],
    [192, 202],
    [255, 255],
  ],
};

/** Parses parametric and point tone curves, omitting identity curves and default splits. */
export function parseCurves(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
): CurvesAdjustment | undefined {
  const parametric = parseParametricCurve(descriptions);
  const rgb =
    parsePointCurve(descriptions, 'ToneCurvePV2012') ??
    (usesPv2012 ? undefined : parsePointCurve(descriptions, 'ToneCurve')) ??
    parsePresetPointCurve(descriptions, usesPv2012);
  const red = parsePointCurve(descriptions, 'ToneCurvePV2012Red');
  const green = parsePointCurve(descriptions, 'ToneCurvePV2012Green');
  const blue = parsePointCurve(descriptions, 'ToneCurvePV2012Blue');

  const curves: CurvesAdjustment = {
    ...(parametric === undefined ? {} : { parametric }),
    ...(rgb === undefined ? {} : { rgb }),
    ...(red === undefined ? {} : { red }),
    ...(green === undefined ? {} : { green }),
    ...(blue === undefined ? {} : { blue }),
  };
  return Object.keys(curves).length > 0 ? curves : undefined;
}

function parseParametricCurve(descriptions: readonly XmlElement[]): ParametricCurve | undefined {
  const shadows = readCrsNumber(descriptions, 'ParametricShadows');
  const darks = readCrsNumber(descriptions, 'ParametricDarks');
  const lights = readCrsNumber(descriptions, 'ParametricLights');
  const highlights = readCrsNumber(descriptions, 'ParametricHighlights');

  const parametric: ParametricCurve = {
    ...(isNonZeroFinite(shadows) ? { shadows: normalizeZero(shadows) } : {}),
    ...(isNonZeroFinite(darks) ? { darks: normalizeZero(darks) } : {}),
    ...(isNonZeroFinite(lights) ? { lights: normalizeZero(lights) } : {}),
    ...(isNonZeroFinite(highlights) ? { highlights: normalizeZero(highlights) } : {}),
  };

  // Lightroom always writes default split points (25/50/75) even when all four sliders are 0.
  if (Object.keys(parametric).length === 0) {
    return undefined;
  }

  const shadowSplit = readCrsNumber(descriptions, 'ParametricShadowSplit');
  const midtoneSplit = readCrsNumber(descriptions, 'ParametricMidtoneSplit');
  const highlightSplit = readCrsNumber(descriptions, 'ParametricHighlightSplit');

  if (shadowSplit !== undefined && shadowSplit !== DEFAULT_PARAMETRIC_SHADOW_SPLIT) {
    parametric.shadowSplit = normalizeZero(shadowSplit);
  }
  if (midtoneSplit !== undefined && midtoneSplit !== DEFAULT_PARAMETRIC_MIDTONE_SPLIT) {
    parametric.midtoneSplit = normalizeZero(midtoneSplit);
  }
  if (highlightSplit !== undefined && highlightSplit !== DEFAULT_PARAMETRIC_HIGHLIGHT_SPLIT) {
    parametric.highlightSplit = normalizeZero(highlightSplit);
  }

  return parametric;
}

function parsePointCurve(
  descriptions: readonly XmlElement[],
  tagName: string,
): CurvePoint[] | undefined {
  const curveElement = readPropertyElement(descriptions, CRS_NAMESPACE, tagName);
  const items = readRdfContainerItems(curveElement);
  if (items.length < 2) {
    return undefined;
  }

  const points: CurvePoint[] = [];
  for (const item of items) {
    const point = parseCurvePointText(item.text);
    if (point !== undefined) {
      points.push(point);
    }
  }

  if (points.length < 2 || isIdentityPointCurve(points)) {
    return undefined;
  }
  return points;
}

function parsePresetPointCurve(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
): CurvePoint[] | undefined {
  // Only fall back to named presets when explicit curve points were not written in the XMP.
  const hasExplicitCurve =
    readPropertyElement(descriptions, CRS_NAMESPACE, 'ToneCurvePV2012') !== undefined ||
    (!usesPv2012 && readPropertyElement(descriptions, CRS_NAMESPACE, 'ToneCurve') !== undefined);
  if (hasExplicitCurve) {
    return undefined;
  }

  const presetName = (
    readCrsText(descriptions, 'ToneCurveName2012') ??
    (usesPv2012 ? undefined : readCrsText(descriptions, 'ToneCurveName'))
  )?.toLowerCase();
  if (presetName === undefined) {
    return undefined;
  }

  const preset = TONE_CURVE_PRESETS[presetName];
  return preset === undefined ? undefined : preset.map(([input, output]) => [input, output]);
}

function parseCurvePointText(text: string): CurvePoint | undefined {
  const parts = text.split(',');
  if (parts.length !== 2) {
    return undefined;
  }
  const input = parseFiniteNumber(parts[0]);
  const output = parseFiniteNumber(parts[1]);
  if (input === undefined || output === undefined) {
    return undefined;
  }
  return [clampByte(input), clampByte(output)];
}

function isIdentityPointCurve(points: readonly CurvePoint[]): boolean {
  const [first] = points;
  const last = points.at(-1);
  if (first === undefined || last === undefined) {
    return true;
  }
  return (
    first[0] === 0 &&
    first[1] === 0 &&
    last[0] === 255 &&
    last[1] === 255 &&
    points.every(([input, output]) => input === output)
  );
}

function clampByte(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 255) {
    return 255;
  }
  return normalizeZero(value);
}
