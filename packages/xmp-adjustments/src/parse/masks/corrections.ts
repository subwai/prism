import {
  CRS_NAMESPACE,
  readCrsBoolean,
  readCrsNumber,
  readCrsText,
  readPropertyElement,
  readRdfContainerItems,
  unwrapRdfResource,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

// Lightroom calls a mask group a "correction": its sliders, plus a list of masks that say where
// they apply. This module finds those elements; the modules beside it turn them into our types.

/** Where Lightroom Classic 11 (2021) and later keep every mask group. */
const MODERN_LIST = 'MaskGroupBasedCorrections';

/** Where older versions kept them: one list per tool. */
const LEGACY_LISTS = [
  'GradientBasedCorrections',
  'CircularGradientBasedCorrections',
  'PaintBasedCorrections',
];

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

/** The settings of a range mask. */
export interface RangeSettings {
  /** What the range selects by. */
  kind: 'color' | 'luminance' | 'depth';
  /** The element that holds the range's own properties. */
  element: XmlElement;
}

/**
 * Finds the corrections that are switched on.
 *
 * The older lists are read only when the modern one is empty. Lightroom moves old corrections into
 * the modern list, so reading both could apply the same one twice.
 */
export function readActiveCorrections(descriptions: readonly XmlElement[]): XmlElement[] {
  const modern = readResources(descriptions, MODERN_LIST);
  const corrections =
    modern.length > 0 ? modern : LEGACY_LISTS.flatMap((list) => readResources(descriptions, list));
  return corrections.filter(
    (correction) => readCrsBoolean([correction], 'CorrectionActive') !== false,
  );
}

/** Finds the masks inside a correction, or the masks grouped inside another mask. */
export function readActiveMasks(container: XmlElement): XmlElement[] {
  const masks = [
    ...readResources([container], 'CorrectionMasks'),
    // The strokes of one brush are grouped here.
    ...readResources([container], 'Masks'),
  ];
  return masks.filter((mask) => readCrsBoolean([mask], 'MaskActive') !== false);
}

/** Reads what kind of mask this is, in lowercase, such as `mask/gradient`. */
export function readMaskType(mask: XmlElement): string | undefined {
  return readCrsText([mask], 'What')?.toLowerCase();
}

/** Tells whether Lightroom's AI made this mask, such as Select Subject or Select Sky. */
export function isAiMask(mask: XmlElement): boolean {
  const type = readMaskType(mask);
  return type !== undefined && AI_MASK_TYPES.has(type);
}

/**
 * Tells whether `owner` selects by distance. That needs a depth map, which Lightroom's AI or the
 * phone's camera makes, so Prism can't reproduce it either.
 */
export function hasDepthRange(owner: XmlElement): boolean {
  return readRangeSettings(owner)?.kind === 'depth';
}

/**
 * Reads the range settings of `owner`: a range mask, or a whole correction in older versions.
 * Returns `undefined` when there are none, or when they are switched off.
 */
export function readRangeSettings(owner: XmlElement): RangeSettings | undefined {
  const property = readPropertyElement([owner], CRS_NAMESPACE, 'CorrectionRangeMask');
  if (property === undefined) {
    return undefined;
  }
  const element = unwrapRdfResource(property);
  switch (readCrsNumber([element], 'Type') ?? 0) {
    case 0: {
      return undefined;
    }
    case 1: {
      return { element, kind: 'color' };
    }
    case 2: {
      return { element, kind: 'luminance' };
    }
    // Lightroom writes -1 for depth.
    default: {
      return { element, kind: 'depth' };
    }
  }
}

function readResources(owners: readonly XmlElement[], listName: string): XmlElement[] {
  const list = readPropertyElement(owners, CRS_NAMESPACE, listName);
  return readRdfContainerItems(list).map((item) => unwrapRdfResource(item));
}
