import { canonicalizeMasks } from '#canonicalize-masks';
import type { MaskGroup } from '#mask-types';
import type {
  ColorAdjustment,
  ColorBand,
  ColorGradingAdjustment,
  CropAdjustment,
  CurvePoint,
  CurvesAdjustment,
  HslBandAdjustment,
  ParametricCurve,
  PhotoAdjustments,
  ToneAdjustment,
  VignetteAdjustment,
  WhiteBalanceAdjustment,
} from '#types';
import { isNonZeroFinite, normalizeZero } from '#xml/rdf';

const CROP_EPSILON = 1e-6;

/** Canonical rendering payload containing only active visual adjustments. */
export interface VisualPayload {
  schemaVersion: 1;
  crop?: CropAdjustment;
  whiteBalance?: Exclude<WhiteBalanceAdjustment, { kind: 'as-shot' }>;
  tone?: ToneAdjustment;
  curves?: CurvesAdjustment;
  color?: ColorAdjustment;
  vignette?: VignetteAdjustment;
  masks?: MaskGroup[];
}

/** Extracts canonical active visual adjustments, or `undefined` when nothing needs rendering. */
export function extractVisualPayload(adjustments: PhotoAdjustments): VisualPayload | undefined {
  if (adjustments.alreadyApplied === true) {
    return undefined;
  }

  const sections = pickDefined({
    color: canonicalizeColor(adjustments.color),
    crop: canonicalizeCrop(adjustments.crop),
    curves: canonicalizeCurves(adjustments.curves),
    masks: canonicalizeMasks(adjustments.masks),
    tone: canonicalizeTone(adjustments.tone),
    vignette: canonicalizeVignette(adjustments.vignette),
    whiteBalance: canonicalizeWhiteBalance(adjustments.whiteBalance),
  });
  return sections === undefined
    ? undefined
    : { ...sections, schemaVersion: adjustments.schemaVersion };
}

function canonicalizeCrop(crop: CropAdjustment | undefined): CropAdjustment | undefined {
  if (crop === undefined) {
    return undefined;
  }
  const top = normalizeZero(crop.top);
  const left = normalizeZero(crop.left);
  const bottom = normalizeZero(crop.bottom);
  const right = normalizeZero(crop.right);
  const angle = normalizeZero(crop.angle);

  const isIdentity =
    Math.abs(top) < CROP_EPSILON &&
    Math.abs(left) < CROP_EPSILON &&
    Math.abs(bottom - 1) < CROP_EPSILON &&
    Math.abs(right - 1) < CROP_EPSILON &&
    Math.abs(angle) < CROP_EPSILON;
  return isIdentity ? undefined : { angle, bottom, left, right, top };
}

function canonicalizeWhiteBalance(
  whiteBalance: WhiteBalanceAdjustment | undefined,
): Exclude<WhiteBalanceAdjustment, { kind: 'as-shot' }> | undefined {
  if (whiteBalance === undefined) {
    return undefined;
  }
  switch (whiteBalance.kind) {
    case 'as-shot': {
      return undefined;
    }
    case 'absolute': {
      return {
        kind: 'absolute',
        temperature: normalizeZero(whiteBalance.temperature),
        tint: normalizeZero(whiteBalance.tint),
      };
    }
    case 'relative': {
      const temperature = normalizeZero(whiteBalance.temperature);
      const tint = normalizeZero(whiteBalance.tint);
      return temperature === 0 && tint === 0 ? undefined : { kind: 'relative', temperature, tint };
    }
    default: {
      return undefined;
    }
  }
}

function canonicalizeTone(tone: ToneAdjustment | undefined): ToneAdjustment | undefined {
  if (tone === undefined) {
    return undefined;
  }
  return pickDefined({
    blacks: nonZeroOrUndefined(tone.blacks),
    contrast: nonZeroOrUndefined(tone.contrast),
    exposure: nonZeroOrUndefined(tone.exposure),
    highlights: nonZeroOrUndefined(tone.highlights),
    shadows: nonZeroOrUndefined(tone.shadows),
    whites: nonZeroOrUndefined(tone.whites),
  });
}

function canonicalizeCurves(curves: CurvesAdjustment | undefined): CurvesAdjustment | undefined {
  if (curves === undefined) {
    return undefined;
  }
  return pickDefined({
    blue: canonicalizePointCurve(curves.blue),
    green: canonicalizePointCurve(curves.green),
    parametric: canonicalizeParametricCurve(curves.parametric),
    red: canonicalizePointCurve(curves.red),
    rgb: canonicalizePointCurve(curves.rgb),
  });
}

function canonicalizeParametricCurve(
  parametric: ParametricCurve | undefined,
): ParametricCurve | undefined {
  if (parametric === undefined) {
    return undefined;
  }
  const sliders = pickDefined({
    darks: nonZeroOrUndefined(parametric.darks),
    highlights: nonZeroOrUndefined(parametric.highlights),
    lights: nonZeroOrUndefined(parametric.lights),
    shadows: nonZeroOrUndefined(parametric.shadows),
  });
  if (sliders === undefined) {
    return undefined;
  }
  const splits = pickDefined({
    highlightSplit: valueIfNotDefault(parametric.highlightSplit, 75),
    midtoneSplit: valueIfNotDefault(parametric.midtoneSplit, 50),
    shadowSplit: valueIfNotDefault(parametric.shadowSplit, 25),
  });
  return splits === undefined ? sliders : { ...sliders, ...splits };
}

function canonicalizePointCurve(
  points: readonly CurvePoint[] | undefined,
): CurvePoint[] | undefined {
  if (points === undefined || points.length < 2) {
    return undefined;
  }
  const normalized: CurvePoint[] = points.map(([input, output]) => [
    normalizeZero(input),
    normalizeZero(output),
  ]);
  const [first] = normalized;
  const last = normalized.at(-1);
  if (
    first?.[0] === 0 &&
    first[1] === 0 &&
    last?.[0] === 255 &&
    last[1] === 255 &&
    normalized.every(([input, output]) => input === output)
  ) {
    return undefined;
  }
  return normalized;
}

function canonicalizeColor(color: ColorAdjustment | undefined): ColorAdjustment | undefined {
  if (color === undefined) {
    return undefined;
  }
  return pickDefined({
    colorGrading: canonicalizeColorGrading(color.colorGrading),
    convertToGrayscale: color.convertToGrayscale === true ? true : undefined,
    grayMixer: canonicalizeGrayMixer(color.grayMixer),
    hsl: canonicalizeHsl(color.hsl),
    saturation: nonZeroOrUndefined(color.saturation),
    vibrance: nonZeroOrUndefined(color.vibrance),
  });
}

function canonicalizeHsl(
  hsl: Partial<Record<ColorBand, HslBandAdjustment>> | undefined,
): Partial<Record<ColorBand, HslBandAdjustment>> | undefined {
  if (hsl === undefined) {
    return undefined;
  }
  const cleaned: Partial<Record<ColorBand, HslBandAdjustment>> = {};
  for (const [band, value] of Object.entries(hsl) as [ColorBand, HslBandAdjustment | undefined][]) {
    if (value === undefined) {
      continue;
    }
    const entry = pickDefined({
      hue: nonZeroOrUndefined(value.hue),
      luminance: nonZeroOrUndefined(value.luminance),
      saturation: nonZeroOrUndefined(value.saturation),
    });
    if (entry !== undefined) {
      cleaned[band] = entry;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function canonicalizeGrayMixer(
  grayMixer: Partial<Record<ColorBand, number>> | undefined,
): Partial<Record<ColorBand, number>> | undefined {
  if (grayMixer === undefined) {
    return undefined;
  }
  const cleaned: Partial<Record<ColorBand, number>> = {};
  for (const [band, weight] of Object.entries(grayMixer) as [ColorBand, number | undefined][]) {
    if (isNonZeroFinite(weight)) {
      cleaned[band] = normalizeZero(weight);
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function canonicalizeColorGrading(
  grading: ColorGradingAdjustment | undefined,
): ColorGradingAdjustment | undefined {
  if (grading === undefined) {
    return undefined;
  }
  const wheels = pickDefined({
    highlightHue: hueIfActive(grading.highlightHue, grading.highlightSat),
    highlightLum: nonZeroOrUndefined(grading.highlightLum),
    highlightSat: positiveOrUndefined(grading.highlightSat),
    midtoneHue: hueIfActive(grading.midtoneHue, grading.midtoneSat),
    midtoneLum: nonZeroOrUndefined(grading.midtoneLum),
    midtoneSat: positiveOrUndefined(grading.midtoneSat),
    shadowHue: hueIfActive(grading.shadowHue, grading.shadowSat),
    shadowLum: nonZeroOrUndefined(grading.shadowLum),
    shadowSat: positiveOrUndefined(grading.shadowSat),
  });
  if (wheels === undefined) {
    return undefined;
  }
  const globalControls = pickDefined({
    balance: nonZeroOrUndefined(grading.balance),
    blending: valueIfNotDefault(grading.blending, 50),
  });
  return globalControls === undefined ? wheels : { ...wheels, ...globalControls };
}

function canonicalizeVignette(
  vignette: VignetteAdjustment | undefined,
): VignetteAdjustment | undefined {
  if (vignette === undefined || !isNonZeroFinite(vignette.amount)) {
    return undefined;
  }
  const extras = pickDefined({
    feather: valueIfNotDefault(vignette.feather, 50),
    highlights: nonZeroOrUndefined(vignette.highlights),
    midpoint: valueIfNotDefault(vignette.midpoint, 50),
    roundness: nonZeroOrUndefined(vignette.roundness),
  });
  const amount = normalizeZero(vignette.amount);
  return extras === undefined ? { amount } : { amount, ...extras };
}

function pickDefined<Fields extends object>(record: Fields): Partial<Fields> | undefined {
  const result: Partial<Fields> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(record) as [keyof Fields, Fields[keyof Fields]][]) {
    if (value !== undefined) {
      result[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? result : undefined;
}

function nonZeroOrUndefined(value: number | undefined): number | undefined {
  return isNonZeroFinite(value) ? normalizeZero(value) : undefined;
}

function positiveOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? normalizeZero(value)
    : undefined;
}

function hueIfActive(hue: number | undefined, sat: number | undefined): number | undefined {
  return positiveOrUndefined(sat) === undefined ? undefined : normalizeZero(hue ?? 0);
}

function valueIfNotDefault(value: number | undefined, defaultValue: number): number | undefined {
  return value !== undefined && Number.isFinite(value) && value !== defaultValue
    ? normalizeZero(value)
    : undefined;
}
