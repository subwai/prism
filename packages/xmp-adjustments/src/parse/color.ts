import type {
  ColorAdjustment,
  ColorBand,
  ColorGradingAdjustment,
  HslBandAdjustment,
  VignetteAdjustment,
} from '#types';
import { isNonZeroFinite, normalizeZero, readCrsBoolean, readCrsNumber } from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const DEFAULT_COLOR_GRADE_BLENDING = 50;
const DEFAULT_VIGNETTE_MIDPOINT = 50;
const DEFAULT_VIGNETTE_FEATHER = 50;

const COLOR_BANDS: readonly { band: ColorBand; tagSuffix: string }[] = [
  { band: 'red', tagSuffix: 'Red' },
  { band: 'orange', tagSuffix: 'Orange' },
  { band: 'yellow', tagSuffix: 'Yellow' },
  { band: 'green', tagSuffix: 'Green' },
  { band: 'aqua', tagSuffix: 'Aqua' },
  { band: 'blue', tagSuffix: 'Blue' },
  { band: 'purple', tagSuffix: 'Purple' },
  { band: 'magenta', tagSuffix: 'Magenta' },
];

/** Parses vibrance, saturation, grayscale conversion, 8-band HSL, GrayMixer, and color grading. */
export function parseColor(descriptions: readonly XmlElement[]): ColorAdjustment | undefined {
  const vibrance = readCrsNumber(descriptions, 'Vibrance');
  const saturation = readCrsNumber(descriptions, 'Saturation');
  const convertToGrayscale = readCrsBoolean(descriptions, 'ConvertToGrayscale') === true;

  // Lightroom only applies GrayMixer in B&W mode and ignores HSL in B&W mode, while leaving
  // stale tags from whichever mode was previously active.
  const grayMixer = convertToGrayscale ? parseGrayMixer(descriptions) : undefined;
  const hsl = convertToGrayscale ? undefined : parseHsl(descriptions);
  const colorGrading = parseColorGrading(descriptions);

  const color: ColorAdjustment = {
    ...(isNonZeroFinite(vibrance) ? { vibrance: normalizeZero(vibrance) } : {}),
    ...(isNonZeroFinite(saturation) ? { saturation: normalizeZero(saturation) } : {}),
    ...(convertToGrayscale ? { convertToGrayscale: true } : {}),
    ...(hsl === undefined ? {} : { hsl }),
    ...(grayMixer === undefined ? {} : { grayMixer }),
    ...(colorGrading === undefined ? {} : { colorGrading }),
  };

  return Object.keys(color).length > 0 ? color : undefined;
}

/** Parses post-crop vignette settings, omitting the whole block when amount is zero. */
export function parseVignette(descriptions: readonly XmlElement[]): VignetteAdjustment | undefined {
  const amount = readCrsNumber(descriptions, 'PostCropVignetteAmount');
  if (!isNonZeroFinite(amount)) {
    return undefined;
  }

  const midpoint = readCrsNumber(descriptions, 'PostCropVignetteMidpoint');
  const roundness = readCrsNumber(descriptions, 'PostCropVignetteRoundness');
  const feather = readCrsNumber(descriptions, 'PostCropVignetteFeather');
  const highlights = readCrsNumber(descriptions, 'PostCropVignetteHighlightContrast');

  return {
    amount: normalizeZero(amount),
    ...(midpoint !== undefined && midpoint !== DEFAULT_VIGNETTE_MIDPOINT
      ? { midpoint: normalizeZero(midpoint) }
      : {}),
    ...(isNonZeroFinite(roundness) ? { roundness: normalizeZero(roundness) } : {}),
    ...(feather !== undefined && feather !== DEFAULT_VIGNETTE_FEATHER
      ? { feather: normalizeZero(feather) }
      : {}),
    ...(isNonZeroFinite(highlights) ? { highlights: normalizeZero(highlights) } : {}),
  };
}

function parseHsl(
  descriptions: readonly XmlElement[],
): Partial<Record<ColorBand, HslBandAdjustment>> | undefined {
  const hsl: Partial<Record<ColorBand, HslBandAdjustment>> = {};

  for (const { band, tagSuffix } of COLOR_BANDS) {
    const hue = readCrsNumber(descriptions, `HueAdjustment${tagSuffix}`);
    const saturation = readCrsNumber(descriptions, `SaturationAdjustment${tagSuffix}`);
    const luminance = readCrsNumber(descriptions, `LuminanceAdjustment${tagSuffix}`);

    const entry: HslBandAdjustment = {
      ...(isNonZeroFinite(hue) ? { hue: normalizeZero(hue) } : {}),
      ...(isNonZeroFinite(saturation) ? { saturation: normalizeZero(saturation) } : {}),
      ...(isNonZeroFinite(luminance) ? { luminance: normalizeZero(luminance) } : {}),
    };
    if (Object.keys(entry).length > 0) {
      hsl[band] = entry;
    }
  }

  return Object.keys(hsl).length > 0 ? hsl : undefined;
}

function parseGrayMixer(
  descriptions: readonly XmlElement[],
): Partial<Record<ColorBand, number>> | undefined {
  const grayMixer: Partial<Record<ColorBand, number>> = {};

  for (const { band, tagSuffix } of COLOR_BANDS) {
    const weight = readCrsNumber(descriptions, `GrayMixer${tagSuffix}`);
    if (isNonZeroFinite(weight)) {
      grayMixer[band] = normalizeZero(weight);
    }
  }

  return Object.keys(grayMixer).length > 0 ? grayMixer : undefined;
}

function parseColorGrading(
  descriptions: readonly XmlElement[],
): ColorGradingAdjustment | undefined {
  const shadowSat = readCrsNumber(descriptions, 'SplitToningShadowSaturation');
  const shadowLum = readCrsNumber(descriptions, 'ColorGradeShadowLum');
  const midtoneSat = readCrsNumber(descriptions, 'ColorGradeMidtoneSat');
  const midtoneLum = readCrsNumber(descriptions, 'ColorGradeMidtoneLum');
  const highlightSat = readCrsNumber(descriptions, 'SplitToningHighlightSaturation');
  const highlightLum = readCrsNumber(descriptions, 'ColorGradeHighlightLum');

  const grading: ColorGradingAdjustment = {
    ...(shadowSat !== undefined && shadowSat > 0
      ? {
          shadowHue: normalizeZero(readCrsNumber(descriptions, 'SplitToningShadowHue') ?? 0),
          shadowSat: normalizeZero(shadowSat),
        }
      : {}),
    ...(isNonZeroFinite(shadowLum) ? { shadowLum: normalizeZero(shadowLum) } : {}),
    ...(midtoneSat !== undefined && midtoneSat > 0
      ? {
          midtoneHue: normalizeZero(readCrsNumber(descriptions, 'ColorGradeMidtoneHue') ?? 0),
          midtoneSat: normalizeZero(midtoneSat),
        }
      : {}),
    ...(isNonZeroFinite(midtoneLum) ? { midtoneLum: normalizeZero(midtoneLum) } : {}),
    ...(highlightSat !== undefined && highlightSat > 0
      ? {
          highlightHue: normalizeZero(readCrsNumber(descriptions, 'SplitToningHighlightHue') ?? 0),
          highlightSat: normalizeZero(highlightSat),
        }
      : {}),
    ...(isNonZeroFinite(highlightLum) ? { highlightLum: normalizeZero(highlightLum) } : {}),
  };

  // Balance and blending have no visual effect unless at least one wheel is active.
  if (Object.keys(grading).length === 0) {
    return undefined;
  }

  const balance = readCrsNumber(descriptions, 'SplitToningBalance');
  const blending = readCrsNumber(descriptions, 'ColorGradeBlending');
  if (isNonZeroFinite(balance)) {
    grading.balance = normalizeZero(balance);
  }
  if (blending !== undefined && blending !== DEFAULT_COLOR_GRADE_BLENDING) {
    grading.blending = normalizeZero(blending);
  }

  return grading;
}
