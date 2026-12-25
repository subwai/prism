import type { PlanEntry } from '#services/trash/plan-entry';

/** Rated, but its rating or name would not let it through: the person said otherwise of it. */
export function isConflict(entry: PlanEntry): boolean {
  return entry.rating !== undefined && !entry.matches;
}

/**
 * Counts top-level conflict entries reachable inside `folderId` if it were trashed whole.
 * Memoized on `cache` so nested matching folders set to `only` or `keep` visit each entry at
 * most once instead of re-walking subtrees exponentially.
 */
export function countConflicts(
  children: Map<string, PlanEntry[]>,
  cache: Map<string, number>,
  folderId: string,
): number {
  const cached = cache.get(folderId);
  if (cached !== undefined) {
    return cached;
  }
  let total = 0;
  for (const child of children.get(folderId) ?? []) {
    if (child.kind === 'file' || child.lockedHidden) {
      continue;
    }
    if (isConflict(child)) {
      total += 1;
    } else if (child.kind === 'directory') {
      total += countConflicts(children, cache, child.id);
    }
  }
  cache.set(folderId, total);
  return total;
}
