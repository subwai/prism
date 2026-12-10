import { type Rating, RATINGS } from '@prism/shared';
import path from 'node:path';

// Entry IDs are paths relative to the library's folder, which is `.`.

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

/**
 * Whether `id` names a place inside the library, as every entry's ID does: `.` for the library's
 * folder, or a path inside it, written as `path.normalize` writes it. Reading a folder joins its
 * ID to the library's path, so an ID such as `../other` would read a folder outside it.
 */
export function isInsideLibrary(id: string): boolean {
  return (
    id === '.' ||
    (!path.isAbsolute(id) &&
      path.normalize(id) === id &&
      id !== '..' &&
      !id.startsWith(`..${path.sep}`))
  );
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

/** How deep `id` is inside the library, whose own folder is `.`. */
export function depthOf(id: string): number {
  return id === '.' ? 0 : id.split(path.sep).length;
}

/** `id` as it is once the entry `from`, or a folder holding it, is moved to `to`. */
export function movedId(id: string, from: string, to: string): string {
  if (id === from) {
    return to;
  }
  return id.startsWith(`${from}${path.sep}`) ? to + id.slice(from.length) : id;
}

/** The IDs among `ids` that are `folderId` itself or inside it. */
export function idsWithin(folderId: string, ids: Iterable<string>): string[] {
  const prefix = `${folderId}${path.sep}`;
  return [...ids].filter((id) => id === folderId || id.startsWith(prefix));
}

/** Whether `id` is inside one of `folders`. */
export function isInsideAny(folders: Set<string>, id: string): boolean {
  for (let parent = path.dirname(id); parent !== '.'; parent = path.dirname(parent)) {
    if (folders.has(parent)) {
      return true;
    }
  }
  return false;
}
