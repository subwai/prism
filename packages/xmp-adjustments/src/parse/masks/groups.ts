import type { MaskGroup, MaskShape } from '#mask-types';
import {
  readActiveCorrections,
  readActiveMasks,
  readRangeSettings,
} from '#parse/masks/corrections';
import { parseLocalAdjustments } from '#parse/masks/local-adjustments';
import { parseMaskShape, parseRangeShape, readCombination } from '#parse/masks/shapes';
import { readCrsNumber } from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

/** Parses every mask group that changes the photo, or `undefined` when there are none. */
export function parseMasks(descriptions: readonly XmlElement[]): MaskGroup[] | undefined {
  const groups = readActiveCorrections(descriptions)
    .map((correction) => parseMaskGroup(correction))
    .filter((group) => group !== undefined);
  return groups.length > 0 ? groups : undefined;
}

function parseMaskGroup(correction: XmlElement): MaskGroup | undefined {
  const adjustments = parseLocalAdjustments(correction);
  const amount = readCrsNumber([correction], 'CorrectionAmount') ?? 1;
  if (adjustments === undefined || amount <= 0) {
    return undefined;
  }
  const shapes = parseShapes(correction);
  return shapes.length > 0
    ? { adjustments, amount, enabled: true, inverted: false, shapes }
    : undefined;
}

/**
 * Parses the shapes of a correction, or none when the area can't be built faithfully.
 *
 * Some masks can't be drawn, such as AI masks. Leaving one out must never make the sliders cover
 * more of the photo than Lightroom did. Without a shape that adds, the area is only smaller. Without
 * one that subtracts or intersects, it would be larger, so the whole group is dropped.
 */
function parseShapes(correction: XmlElement): MaskShape[] {
  const shapes: MaskShape[] = [];
  for (const mask of readActiveMasks(correction)) {
    const combination = readCombination(mask);
    const shape = parseMaskShape(mask, combination);
    if (shape !== undefined) {
      shapes.push(shape);
    } else if (combination.op !== 'add') {
      return [];
    }
  }

  // Before Lightroom Classic 11, a range belonged to the whole correction and narrowed its area.
  const range = readRangeSettings(correction);
  if (range !== undefined) {
    const shape = parseRangeShape(range, { inverted: false, op: 'intersect' });
    if (shape === undefined) {
      return [];
    }
    shapes.push(shape);
  }

  return startAtFirstAdd(shapes);
}

/** Drops the shapes before the first one that adds: until then, there is no area to cut from. */
function startAtFirstAdd(shapes: readonly MaskShape[]): MaskShape[] {
  const firstAdd = shapes.findIndex((shape) => shape.op === 'add');
  return firstAdd === -1 ? [] : shapes.slice(firstAdd);
}
