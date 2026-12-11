import { createHash } from 'node:crypto';

const HASH_PREFIX = 'sha256:';

/**
 * Returns the hash of a Trash plan: which exact paths it sends to the Trash, in any order.
 *
 * The paths are sorted by their characters' codes, not by locale, and hashed as a JSON array, so
 * every machine gets the same hash for the same set of paths, whatever characters they hold.
 */
export function hashTrashPlan(paths: readonly string[]): string {
  const sortedPaths = paths.toSorted(compareByCharacterCodes);
  const digest = createHash('sha256').update(JSON.stringify(sortedPaths), 'utf8').digest('hex');
  return `${HASH_PREFIX}${digest}`;
}

function compareByCharacterCodes(first: string, second: string): number {
  if (first === second) {
    return 0;
  }
  return first < second ? -1 : 1;
}
