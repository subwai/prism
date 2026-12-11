import path from 'node:path';

/**
 * The entry ID of `slashPath`, a path in the library written with `/`, as this system writes IDs:
 * with `\` between folders on Windows. Tests name entries with `/` so they read the same
 * everywhere.
 */
export function entryId(slashPath: string): string {
  return path.join(...slashPath.split('/'));
}
