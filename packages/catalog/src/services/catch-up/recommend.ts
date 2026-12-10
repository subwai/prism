import type { CatalogDatabase } from '#database/catalog-database';
import { CATALOG_SYNC_SCHEMA_VERSION, readCatalogMeta } from '#repositories/catalog-meta';
import { countEntries } from '#repositories/entries/entries';
import { countStructuralEntryChangesSince } from '#repositories/entries/sync-entries';
import {
  CATCH_UP_SNAPSHOT_RATIO,
  type CatchUpRecommendation,
  DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
} from '#services/catch-up/types';

/** Options for checking whether a client should catch up incrementally or take a fresh snapshot. */
export interface RecommendCatchUpOptions {
  sinceChangeNumber: number;
  expectedEpoch?: string;
  /** Max ratio of structural (non-details-only) entry changes to total entries (default 0.1). */
  snapshotRatio?: number;
  /** Minimum library entry count before the ratio check triggers a snapshot (default 100). */
  minEntriesForRatio?: number;
}

/**
 * Checks whether a client at `sinceChangeNumber` / `expectedEpoch` can catch up incrementally or
 * must fetch a fresh snapshot (due to epoch rotation, pruned tombstones past the 90-day window,
 * or >10% structural non-details row changes).
 */
export function recommendCatchUp(
  db: CatalogDatabase,
  library: number,
  options: RecommendCatchUpOptions,
): CatchUpRecommendation {
  const {
    expectedEpoch,
    minEntriesForRatio = DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
    sinceChangeNumber,
    snapshotRatio = CATCH_UP_SNAPSHOT_RATIO,
  } = options;
  const meta = readCatalogMeta(db) ?? {
    changeNumber: 0,
    epoch: '',
    minRetainedChangeNumber: 0,
    schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
  };
  const totalEntries = countEntries(db, library);

  if (expectedEpoch !== undefined && expectedEpoch !== meta.epoch) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'snapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason: 'epochChanged',
      totalEntries,
    };
  }

  if (sinceChangeNumber < meta.minRetainedChangeNumber) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'snapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason: 'tombstonesPruned',
      totalEntries,
    };
  }

  const maxStructural = Math.floor(totalEntries * snapshotRatio);
  const cap = totalEntries >= minEntriesForRatio ? maxStructural + 1 : minEntriesForRatio + 1;
  const structuralChanges = countStructuralEntryChangesSince(db, library, sinceChangeNumber, cap);

  if (totalEntries >= minEntriesForRatio && structuralChanges > maxStructural) {
    return {
      currentChangeNumber: meta.changeNumber,
      epoch: meta.epoch,
      kind: 'snapshot',
      minRetainedChangeNumber: meta.minRetainedChangeNumber,
      reason: 'tooManyChanges',
      structuralChanges,
      totalEntries,
    };
  }

  return {
    currentChangeNumber: meta.changeNumber,
    epoch: meta.epoch,
    kind: 'catchUp',
    structuralChanges,
    totalEntries,
  };
}
