import { LIBRARY_ROOT_PATH, normalizeLibraryPath } from '#paths/normalize';

/** Why two distinct paths collide on case-insensitive or Unicode-normalizing filesystems. */
export type PathCollisionKind = 'case' | 'unicode' | 'case-and-unicode';

/** A group of distinct exact paths or folder prefixes that map to the same match key. */
export interface PathCollision {
  kind: PathCollisionKind;
  /** Case-folded NFC path (or folder prefix) shared by the colliding entries. */
  matchKey: string;
  /** The distinct exact paths or prefixes that collide at `matchKey`. */
  paths: readonly string[];
}

interface CollisionGroup {
  exact: Set<string>;
  exactLower: Set<string>;
  nfc: Set<string>;
}

function classifyGroup(group: CollisionGroup): PathCollisionKind {
  if (group.nfc.size === 1) {
    return 'unicode';
  }
  if (group.exactLower.size === 1) {
    return 'case';
  }
  return 'case-and-unicode';
}

function addExactPrefixes(groups: Map<string, CollisionGroup>, rawPath: string): void {
  const parsed = normalizeLibraryPath(rawPath, { allowRoot: true });
  if (parsed.kind !== 'valid' || parsed.value.normalized === LIBRARY_ROOT_PATH) {
    return;
  }

  // Split exact path on `/` and `\` so each prefix preserves the exact bytes of its segments.
  const exactSegments = rawPath.split(/[\\/]/u);
  const { segments: nfcSegments } = parsed.value;

  let exactPrefix = '';
  let nfcPrefix = '';
  for (let index = 0; index < nfcSegments.length; index += 1) {
    const exactSegment = exactSegments[index] ?? '';
    const nfcSegment = nfcSegments[index] ?? '';
    exactPrefix = index === 0 ? exactSegment : `${exactPrefix}/${exactSegment}`;
    nfcPrefix = index === 0 ? nfcSegment : `${nfcPrefix}/${nfcSegment}`;
    const matchKey = nfcPrefix.toLowerCase();

    let group = groups.get(matchKey);
    if (!group) {
      group = { exact: new Set(), exactLower: new Set(), nfc: new Set() };
      groups.set(matchKey, group);
    }
    group.exact.add(exactPrefix);
    group.exactLower.add(exactPrefix.toLowerCase());
    group.nfc.add(nfcPrefix);
  }
}

/**
 * Finds names that differ only by case or Unicode normalization form across a set of
 * library-relative paths, including colliding parent folder prefixes (such as `Trips/a.jpg` and
 * `trips/b.jpg`). Invalid paths are skipped.
 */
export function findPathCollisions(paths: Iterable<string>): PathCollision[] {
  const groups = new Map<string, CollisionGroup>();
  for (const candidate of paths) {
    addExactPrefixes(groups, candidate);
  }

  const collisions: PathCollision[] = [];
  for (const [matchKey, group] of groups) {
    if (group.exact.size > 1) {
      collisions.push({
        kind: classifyGroup(group),
        matchKey,
        paths: [...group.exact].toSorted(),
      });
    }
  }
  return collisions;
}

/**
 * Checks whether two library-relative paths collide by case or Unicode normalization form at any
 * shared prefix or full path. Returns `null` if they are identical or do not collide.
 */
export function detectPathCollision(first: string, second: string): PathCollisionKind | null {
  const collisions = findPathCollisions([first, second]);
  return collisions[0]?.kind ?? null;
}
