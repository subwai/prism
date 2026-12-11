import { isInsideLibrary, type Rating, RATINGS } from '@prism/shared';

// Checks of IDs, names and ratings that come from the window or from a file, which may hold
// anything. What an entry ID is, and the steps that take one apart, are in `@prism/shared`.

export const MAX_ID_LENGTH = 32_768;

const EXPECTED_STRING = 'Expected a nonempty string.';
const NOT_IN_LIBRARY = 'Expected an entry inside the library.';
const INVALID_RATING = 'Rate it from one to five stars.';

/** Whether `value`, say as a file kept it, is an ID or name. */
export function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

/** Checks an ID or name, which may be anything. */
export function requireString(value: unknown): asserts value is string {
  if (!isString(value)) {
    throw new Error(EXPECTED_STRING);
  }
}

/** Checks the ID of an entry or folder, which must be inside the library. */
export function requireEntryId(value: unknown): asserts value is string {
  requireString(value);
  if (!isInsideLibrary(value)) {
    throw new Error(NOT_IN_LIBRARY);
  }
}

/** Checks a rating given to an entry: one to five stars, or `null` for none. */
export function requireRating(value: unknown): asserts value is Rating | null {
  if (value !== null && !(RATINGS as readonly unknown[]).includes(value)) {
    throw new Error(INVALID_RATING);
  }
}
