import type { UnsupportedAdjustment } from '#types';
import {
  CRS_NAMESPACE,
  readPropertyElement,
  readPropertyText,
  readRdfContainerItems,
  unwrapRdfResource,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const AI_MASK_TYPES = new Set([
  'mask/ai',
  'mask/background',
  'mask/face',
  'mask/image',
  'mask/landscape',
  'mask/object',
  'mask/people',
  'mask/person',
  'mask/sky',
  'mask/subject',
]);

/**
 * Detects Lightroom features present in `descriptions` that Prism cannot reproduce.
 *
 * Returns a deduplicated, alphabetically sorted list, or `undefined` when none are active.
 */
export function detectUnsupportedAdjustments(
  descriptions: readonly XmlElement[],
): UnsupportedAdjustment[] | undefined {
  const found = new Set<UnsupportedAdjustment>();

  if (hasAiMasks(descriptions)) {
    found.add('ai-mask');
  }
  if (hasHealing(descriptions)) {
    found.add('healing');
  }
  if (hasRedEye(descriptions)) {
    found.add('red-eye');
  }
  if (hasAiDenoise(descriptions)) {
    found.add('denoise-ai');
  }
  if (hasLensProfile(descriptions)) {
    found.add('lens-profile');
  }
  if (hasTransform(descriptions)) {
    found.add('transform');
  }

  if (found.size === 0) {
    return undefined;
  }

  return [...found].toSorted();
}

function hasAiMasks(descriptions: readonly XmlElement[]): boolean {
  const corrections = readPropertyElement(descriptions, CRS_NAMESPACE, 'MaskGroupBasedCorrections');
  const groups = readRdfContainerItems(corrections);

  for (const item of groups) {
    const group = unwrapRdfResource(item);
    if (isExplicitlyDisabled(readPropertyText([group], CRS_NAMESPACE, 'CorrectionActive'))) {
      continue;
    }
    if (containsActiveAiMask(group)) {
      return true;
    }
  }

  return false;
}

function containsActiveAiMask(container: XmlElement): boolean {
  const masksElement = readPropertyElement([container], CRS_NAMESPACE, 'CorrectionMasks');
  const masks = readRdfContainerItems(masksElement);

  for (const item of masks) {
    const mask = unwrapRdfResource(item);
    if (isExplicitlyDisabled(readPropertyText([mask], CRS_NAMESPACE, 'MaskActive'))) {
      continue;
    }

    const maskType = readPropertyText([mask], CRS_NAMESPACE, 'What')?.toLowerCase();
    if (maskType !== undefined && AI_MASK_TYPES.has(maskType)) {
      return true;
    }

    // Compound and intersected masks nest child masks under their own `CorrectionMasks`.
    if (containsActiveAiMask(mask)) {
      return true;
    }
  }

  return false;
}

function hasHealing(descriptions: readonly XmlElement[]): boolean {
  const retouchAreas = readPropertyElement(descriptions, CRS_NAMESPACE, 'RetouchAreas');
  const areaItems = readRdfContainerItems(retouchAreas);
  for (const item of areaItems) {
    const area = unwrapRdfResource(item);
    const spotState = readPropertyText([area], CRS_NAMESPACE, 'SpotState')?.toLowerCase();
    const enabled = readPropertyText([area], CRS_NAMESPACE, 'Enabled');
    if (spotState !== 'inactive' && !isExplicitlyDisabled(enabled)) {
      return true;
    }
  }

  const legacyRetouch = readPropertyElement(descriptions, CRS_NAMESPACE, 'RetouchInfo');
  return readRdfContainerItems(legacyRetouch).length > 0;
}

function hasRedEye(descriptions: readonly XmlElement[]): boolean {
  const redEye = readPropertyElement(descriptions, CRS_NAMESPACE, 'RedEyeInfo');
  if (readRdfContainerItems(redEye).length > 0) {
    return true;
  }

  const petEye = readPropertyElement(descriptions, CRS_NAMESPACE, 'PetEyeInfo');
  return readRdfContainerItems(petEye).length > 0;
}

function hasAiDenoise(descriptions: readonly XmlElement[]): boolean {
  // Classic `LuminanceSmoothing` / `ColorNoiseReduction` are non-AI and intentionally ignored here.
  if (
    isEnabledFlag(readPropertyText(descriptions, CRS_NAMESPACE, 'DenoiseActive')) ||
    isEnabledFlag(readPropertyText(descriptions, CRS_NAMESPACE, 'RawDetails')) ||
    isEnabledFlag(readPropertyText(descriptions, CRS_NAMESPACE, 'SuperResolution'))
  ) {
    return true;
  }

  if (
    isEnabledOrPositive(readPropertyText(descriptions, CRS_NAMESPACE, 'Denoise')) ||
    isEnabledOrPositive(readPropertyText(descriptions, CRS_NAMESPACE, 'DenoiseAmount')) ||
    isEnabledOrPositive(readPropertyText(descriptions, CRS_NAMESPACE, 'AIDenoise')) ||
    isEnabledOrPositive(readPropertyText(descriptions, CRS_NAMESPACE, 'AIDenoiseAmount'))
  ) {
    return true;
  }

  const enhanceElement = readPropertyElement(descriptions, CRS_NAMESPACE, 'Enhance');
  if (enhanceElement !== undefined) {
    const enhance = unwrapRdfResource(enhanceElement);
    if (
      isEnabledFlag(readPropertyText([enhance], CRS_NAMESPACE, 'RawDetails')) ||
      isEnabledFlag(readPropertyText([enhance], CRS_NAMESPACE, 'SuperResolution')) ||
      isEnabledOrPositive(readPropertyText([enhance], CRS_NAMESPACE, 'Denoise')) ||
      isEnabledOrPositive(readPropertyText([enhance], CRS_NAMESPACE, 'DenoiseAmount'))
    ) {
      return true;
    }
  }

  return false;
}

function hasLensProfile(descriptions: readonly XmlElement[]): boolean {
  if (
    isEnabledFlag(readPropertyText(descriptions, CRS_NAMESPACE, 'LensProfileEnable')) ||
    isEnabledFlag(readPropertyText(descriptions, CRS_NAMESPACE, 'AutoLateralCA'))
  ) {
    return true;
  }

  return (
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'LensManualDistortionAmount')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'VignetteAmount')) ||
    isPositiveNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'DefringePurpleAmount')) ||
    isPositiveNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'DefringeGreenAmount'))
  );
}

function hasTransform(descriptions: readonly XmlElement[]): boolean {
  if (
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveUpright')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveVertical')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveHorizontal')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveRotate')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveAspect')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveX')) ||
    isNonZeroNumber(readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveY'))
  ) {
    return true;
  }

  const scaleText = readPropertyText(descriptions, CRS_NAMESPACE, 'PerspectiveScale');
  if (scaleText !== undefined) {
    const scale = Number(scaleText);
    if (Number.isFinite(scale) && scale !== 100) {
      return true;
    }
  }

  return false;
}

function isExplicitlyDisabled(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.toLowerCase();
  return normalized === 'false' || normalized === '0';
}

function isEnabledFlag(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function isEnabledOrPositive(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0;
}

function isNonZeroNumber(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed !== 0;
}

function isPositiveNumber(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0;
}
