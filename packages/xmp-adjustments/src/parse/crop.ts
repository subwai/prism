import type { CropAdjustment } from '#types';
import { normalizeZero, readCrsBoolean, readCrsNumber } from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const CROP_EPSILON = 1e-6;

/** Parses the crop and straighten angle, or `undefined` when the whole photo is kept. */
export function parseCrop(descriptions: readonly XmlElement[]): CropAdjustment | undefined {
  if (readCrsBoolean(descriptions, 'HasCrop') !== true) {
    return undefined;
  }

  const top = clampUnit(readCrsNumber(descriptions, 'CropTop') ?? 0);
  const left = clampUnit(readCrsNumber(descriptions, 'CropLeft') ?? 0);
  const bottom = clampUnit(readCrsNumber(descriptions, 'CropBottom') ?? 1);
  const right = clampUnit(readCrsNumber(descriptions, 'CropRight') ?? 1);
  const angle = normalizeZero(readCrsNumber(descriptions, 'CropAngle') ?? 0);

  if (!canHaveArea({ angle, bottom, left, right, top })) {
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

/**
 * Tells whether a crop with these corners can hold any of the photo.
 *
 * The corners turn clockwise with the crop. That moves the top left corner of a tall crop to the
 * right and its bottom right corner to the left, until they pass each other. So on a crop turned
 * clockwise only top and bottom must stay in order, and on one turned counterclockwise, only left
 * and right.
 */
function canHaveArea({ angle, bottom, left, right, top }: CropAdjustment): boolean {
  const isTopAboveBottom = top < bottom;
  const isLeftBeforeRight = left < right;
  if (angle > 0) {
    return isTopAboveBottom;
  }
  if (angle < 0) {
    return isLeftBeforeRight;
  }
  return isTopAboveBottom && isLeftBeforeRight;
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
