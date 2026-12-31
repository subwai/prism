import type { LocalAdjustments } from '#mask-types';
import { isNonZeroFinite, readCrsNumber, roundToMillionths } from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

interface LocalSlider {
  name: keyof LocalAdjustments;
  /** The property names to try, newest first. Versions before 2012 used names without a year. */
  tags: readonly string[];
  /** What a stored 1 means on the slider. */
  scale: number;
}

// Lightroom stores a mask's sliders from -1 to 1. That is -100 to 100 on the slider, except for
// exposure, where it is -4 to 4 stops.
const PERCENT = 100;
const EXPOSURE_STOPS = 4;

const LOCAL_SLIDERS: readonly LocalSlider[] = [
  { name: 'exposure', scale: EXPOSURE_STOPS, tags: ['LocalExposure2012', 'LocalExposure'] },
  { name: 'contrast', scale: PERCENT, tags: ['LocalContrast2012', 'LocalContrast'] },
  { name: 'highlights', scale: PERCENT, tags: ['LocalHighlights2012'] },
  { name: 'shadows', scale: PERCENT, tags: ['LocalShadows2012'] },
  { name: 'whites', scale: PERCENT, tags: ['LocalWhites2012'] },
  { name: 'blacks', scale: PERCENT, tags: ['LocalBlacks2012'] },
  { name: 'temperature', scale: PERCENT, tags: ['LocalTemperature'] },
  { name: 'tint', scale: PERCENT, tags: ['LocalTint'] },
  { name: 'saturation', scale: PERCENT, tags: ['LocalSaturation'] },
  { name: 'clarity', scale: PERCENT, tags: ['LocalClarity2012', 'LocalClarity'] },
  { name: 'luminanceNoise', scale: PERCENT, tags: ['LocalLuminanceNoise'] },
  { name: 'sharpness', scale: PERCENT, tags: ['LocalSharpness'] },
];

/** Reads the moved sliders of a correction, or `undefined` when all of them are at zero. */
export function parseLocalAdjustments(correction: XmlElement): LocalAdjustments | undefined {
  const adjustments: LocalAdjustments = {};
  for (const { name, scale, tags } of LOCAL_SLIDERS) {
    const stored = readFirstNumber(correction, tags);
    const value = roundToMillionths((stored ?? 0) * scale);
    if (isNonZeroFinite(value)) {
      adjustments[name] = value;
    }
  }
  return Object.keys(adjustments).length > 0 ? adjustments : undefined;
}

function readFirstNumber(correction: XmlElement, tags: readonly string[]): number | undefined {
  for (const tag of tags) {
    const value = readCrsNumber([correction], tag);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}
