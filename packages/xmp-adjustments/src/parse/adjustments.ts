import { computeAdjustmentsHash } from '#hash';
import { parseColor, parseVignette } from '#parse/color';
import { parseCurves } from '#parse/curves';
import { detectUnsupportedAdjustments } from '#parse/unsupported';
import type {
  CropAdjustment,
  ParsedAdjustments,
  ParseXmpOptions,
  PhotoAdjustments,
  ToneAdjustment,
  WhiteBalanceAdjustment,
} from '#types';
import { parseXml } from '#xml/parse';
import {
  CRS_NAMESPACE,
  findRdfDescriptions,
  isNonZeroFinite,
  normalizeZero,
  readCrsBoolean,
  readCrsNumber,
  readCrsText,
  readPropertyElement,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const CROP_EPSILON = 1e-6;
const PV2012_MAJOR_MINOR = 6.7;

const WHITE_BALANCE_PRESETS: Readonly<Record<string, { temperature: number; tint: number }>> = {
  cloudy: { temperature: 6500, tint: 10 },
  daylight: { temperature: 5500, tint: 10 },
  flash: { temperature: 5500, tint: 0 },
  fluorescent: { temperature: 3800, tint: 21 },
  shade: { temperature: 7500, tint: 10 },
  tungsten: { temperature: 2850, tint: 0 },
};

/**
 * Parses Adobe Camera Raw (`crs:*`) settings from an `.xmp` sidecar or embedded XMP packet
 * into a normalized `PhotoAdjustments` object and its deterministic `adjustmentsHash`.
 */
export function parseXmpAdjustments(xmpText: string, options?: ParseXmpOptions): ParsedAdjustments {
  const descriptions = findRdfDescriptions(parseXml(xmpText));
  if (descriptions.length === 0) {
    return {
      adjustments: { hasSettings: false, schemaVersion: 1 },
      adjustmentsHash: null,
    };
  }

  const processVersion = readCrsText(descriptions, 'ProcessVersion');
  const rawHasSettings = readCrsBoolean(descriptions, 'HasSettings');
  const rawAlreadyApplied = readCrsBoolean(descriptions, 'AlreadyApplied');

  if (rawAlreadyApplied === true && options?.source !== 'sidecar') {
    const adjustments: PhotoAdjustments = {
      alreadyApplied: true,
      hasSettings: rawHasSettings ?? false,
      schemaVersion: 1,
      ...(processVersion === undefined ? {} : { processVersion }),
    };
    return { adjustments, adjustmentsHash: null };
  }

  const adjustments = buildActiveAdjustments(descriptions, processVersion, rawHasSettings);
  return {
    adjustments,
    adjustmentsHash: computeAdjustmentsHash(adjustments),
  };
}

function buildActiveAdjustments(
  descriptions: readonly XmlElement[],
  processVersion: string | undefined,
  rawHasSettings: boolean | undefined,
): PhotoAdjustments {
  const usesPv2012 = isPv2012OrNewer(descriptions, processVersion);
  const crop = parseCrop(descriptions);
  const whiteBalance = parseWhiteBalance(descriptions);
  const tone = parseTone(descriptions, usesPv2012, processVersion);
  const curves = parseCurves(descriptions, usesPv2012);
  const color = parseColor(descriptions);
  const vignette = parseVignette(descriptions);
  const unsupported = detectUnsupportedAdjustments(descriptions);

  const hasVisual =
    crop !== undefined ||
    whiteBalance !== undefined ||
    tone !== undefined ||
    curves !== undefined ||
    color !== undefined ||
    vignette !== undefined;

  return {
    hasSettings: rawHasSettings === true || hasVisual,
    schemaVersion: 1,
    ...(processVersion === undefined ? {} : { processVersion }),
    ...(crop === undefined ? {} : { crop }),
    ...(whiteBalance === undefined ? {} : { whiteBalance }),
    ...(tone === undefined ? {} : { tone }),
    ...(curves === undefined ? {} : { curves }),
    ...(color === undefined ? {} : { color }),
    ...(vignette === undefined ? {} : { vignette }),
    ...(unsupported === undefined ? {} : { unsupported }),
  };
}

function parseCrop(descriptions: readonly XmlElement[]): CropAdjustment | undefined {
  if (readCrsBoolean(descriptions, 'HasCrop') !== true) {
    return undefined;
  }

  const top = clampUnit(readCrsNumber(descriptions, 'CropTop') ?? 0);
  const left = clampUnit(readCrsNumber(descriptions, 'CropLeft') ?? 0);
  const bottom = clampUnit(readCrsNumber(descriptions, 'CropBottom') ?? 1);
  const right = clampUnit(readCrsNumber(descriptions, 'CropRight') ?? 1);
  const angle = normalizeZero(readCrsNumber(descriptions, 'CropAngle') ?? 0);

  if (bottom <= top || right <= left) {
    return undefined;
  }

  const isIdentity =
    Math.abs(top) < CROP_EPSILON &&
    Math.abs(left) < CROP_EPSILON &&
    Math.abs(bottom - 1) < CROP_EPSILON &&
    Math.abs(right - 1) < CROP_EPSILON &&
    Math.abs(angle) < CROP_EPSILON;
  return isIdentity ? undefined : { angle, bottom, left, right, top };
}

function parseWhiteBalance(
  descriptions: readonly XmlElement[],
): WhiteBalanceAdjustment | undefined {
  const mode = readCrsText(descriptions, 'WhiteBalance')?.toLowerCase();
  const temperature = readCrsNumber(descriptions, 'Temperature');
  const tint = readCrsNumber(descriptions, 'Tint');
  const incrementalTemp = readCrsNumber(descriptions, 'IncrementalTemperature');
  const incrementalTint = readCrsNumber(descriptions, 'IncrementalTint');

  // Lightroom always writes `WhiteBalance="As Shot"` on untouched RAWs, sometimes with camera
  // Kelvin values alongside it. Respect as-shot unless incremental shifts were applied.
  if (mode === 'as shot') {
    return parseRelativeWhiteBalance(incrementalTemp, incrementalTint);
  }

  if (temperature !== undefined && temperature > 0) {
    return {
      kind: 'absolute',
      temperature: normalizeZero(temperature),
      tint: normalizeZero(tint ?? 0),
    };
  }

  const preset = mode === undefined ? undefined : WHITE_BALANCE_PRESETS[mode];
  if (preset !== undefined) {
    return {
      kind: 'absolute',
      temperature: preset.temperature,
      tint: normalizeZero(tint ?? preset.tint),
    };
  }

  return parseRelativeWhiteBalance(incrementalTemp, incrementalTint);
}

function parseRelativeWhiteBalance(
  incrementalTemp: number | undefined,
  incrementalTint: number | undefined,
): WhiteBalanceAdjustment | undefined {
  if (!isNonZeroFinite(incrementalTemp) && !isNonZeroFinite(incrementalTint)) {
    return undefined;
  }
  return {
    kind: 'relative',
    temperature: normalizeZero(incrementalTemp ?? 0),
    tint: normalizeZero(incrementalTint ?? 0),
  };
}

function parseTone(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
  processVersion: string | undefined,
): ToneAdjustment | undefined {
  const exposure = readToneSlider(descriptions, usesPv2012, 'Exposure2012', 'Exposure');
  const contrast = readToneSlider(descriptions, usesPv2012, 'Contrast2012', 'Contrast');
  const highlights = readHighlightsSlider(descriptions, usesPv2012);
  const shadows = readShadowsSlider(descriptions, usesPv2012, processVersion);
  const whites = readToneSlider(descriptions, usesPv2012, 'Whites2012', 'Whites');
  const blacks = readToneSlider(descriptions, usesPv2012, 'Blacks2012', 'Blacks');

  const tone: ToneAdjustment = {
    ...(isNonZeroFinite(exposure) ? { exposure: normalizeZero(exposure) } : {}),
    ...(isNonZeroFinite(contrast) ? { contrast: normalizeZero(contrast) } : {}),
    ...(isNonZeroFinite(highlights) ? { highlights: normalizeZero(highlights) } : {}),
    ...(isNonZeroFinite(shadows) ? { shadows: normalizeZero(shadows) } : {}),
    ...(isNonZeroFinite(whites) ? { whites: normalizeZero(whites) } : {}),
    ...(isNonZeroFinite(blacks) ? { blacks: normalizeZero(blacks) } : {}),
  };

  return Object.keys(tone).length > 0 ? tone : undefined;
}

function readToneSlider(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
  pv2012Tag: string,
  legacyTag: string,
): number | undefined {
  return (
    readCrsNumber(descriptions, pv2012Tag) ??
    (usesPv2012 ? undefined : readCrsNumber(descriptions, legacyTag))
  );
}

function readHighlightsSlider(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
): number | undefined {
  const pv2012 = readCrsNumber(descriptions, 'Highlights2012');
  if (pv2012 !== undefined || usesPv2012) {
    return pv2012;
  }
  const direct = readCrsNumber(descriptions, 'Highlights');
  if (direct !== undefined) {
    return direct;
  }
  const recovery = readCrsNumber(descriptions, 'Recovery');
  return recovery !== undefined && recovery > 0 ? -recovery : undefined;
}

function readShadowsSlider(
  descriptions: readonly XmlElement[],
  usesPv2012: boolean,
  processVersion: string | undefined,
): number | undefined {
  const pv2012 = readCrsNumber(descriptions, 'Shadows2012');
  if (pv2012 !== undefined || usesPv2012) {
    return pv2012;
  }
  const fillLight = readCrsNumber(descriptions, 'FillLight');
  if (fillLight !== undefined) {
    return fillLight;
  }
  // In PV2003/2010 (`ProcessVersion` < 6.7), `crs:Shadows` controlled black clipping (default 5)
  // while `crs:FillLight` lifted shadows. Avoid mistaking legacy black clipping for shadow lift.
  return isLegacyProcessVersion(processVersion)
    ? undefined
    : readCrsNumber(descriptions, 'Shadows');
}

function isPv2012OrNewer(
  descriptions: readonly XmlElement[],
  processVersion: string | undefined,
): boolean {
  if (processVersion !== undefined) {
    const versionNumber = Number(processVersion);
    if (Number.isFinite(versionNumber)) {
      return versionNumber >= PV2012_MAJOR_MINOR;
    }
  }

  return (
    readCrsText(descriptions, 'Exposure2012') !== undefined ||
    readCrsText(descriptions, 'Contrast2012') !== undefined ||
    readCrsText(descriptions, 'Highlights2012') !== undefined ||
    readCrsText(descriptions, 'Shadows2012') !== undefined ||
    readCrsText(descriptions, 'Whites2012') !== undefined ||
    readCrsText(descriptions, 'Blacks2012') !== undefined ||
    readPropertyElement(descriptions, CRS_NAMESPACE, 'ToneCurvePV2012') !== undefined
  );
}

function isLegacyProcessVersion(processVersion: string | undefined): boolean {
  if (processVersion === undefined) {
    return false;
  }
  const versionNumber = Number(processVersion);
  return Number.isFinite(versionNumber) && versionNumber < PV2012_MAJOR_MINOR;
}

function clampUnit(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return normalizeZero(value);
}
