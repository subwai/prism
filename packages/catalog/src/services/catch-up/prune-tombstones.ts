import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { ensureCatalogMeta, updateMinRetainedChangeNumber } from '#repositories/catalog-meta';
import {
  deleteRemovedRowsBefore,
  maxPrunableChangeNumber,
  TOMBSTONE_RETENTION_MS,
} from '#repositories/removed-rows';

/** Result of pruning tombstones older than the 90-day retention window. */
export interface PruneRemovedRowsResult {
  /** Number of expired tombstone rows deleted. */
  pruned: number;
  /** Updated `minRetainedChangeNumber` recorded in `catalog_meta`. */
  minRetainedChangeNumber: number;
}

/**
 * Deletes tombstones from `removed_rows` older than `retentionMs` (90 days by default) and raises
 * `catalog_meta.min_retained_change_number` so any client that fell behind the pruned window is
 * told to take a fresh snapshot.
 */
export function pruneRemovedRows(
  db: CatalogDatabase,
  options: { nowMs?: number; retentionMs?: number } = {},
): PruneRemovedRowsResult {
  const { nowMs = Date.now(), retentionMs = TOMBSTONE_RETENTION_MS } = options;
  const cutoffMs = nowMs - retentionMs;
  let pruned = 0;
  let minRetainedChangeNumber = 0;

  transaction(db, () => {
    ({ minRetainedChangeNumber } = ensureCatalogMeta(db));
    const maxPruned = maxPrunableChangeNumber(db, cutoffMs);
    if (maxPruned === null) {
      return;
    }
    pruned = deleteRemovedRowsBefore(db, cutoffMs);
    if (pruned > 0) {
      updateMinRetainedChangeNumber(db, maxPruned);
      minRetainedChangeNumber = Math.max(minRetainedChangeNumber, maxPruned);
    }
  });

  return { minRetainedChangeNumber, pruned };
}
