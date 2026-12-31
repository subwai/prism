import { type CatalogDatabase, totalChanges } from '#database/catalog-database';
import { entryNumberOf } from '#repositories/entries/entries';
import { setEntryAdjustmentsHash } from '#repositories/entries/save-entry';
import {
  deleteAdjustmentsOfEntry,
  type ParsedAdjustmentsWrite,
  setParsedAdjustments,
  type SidecarMetadata,
  upsertSidecarMetadata,
} from '#repositories/entry-adjustments';
import { refreshSidecarTags } from '#services/details/sidecar-tags';
import type { WriteEffects } from '#services/writes/commit-write';
import { parentIdOf } from '@prism/shared';

/** Applies an adjustments write (`upsertSidecars`, `clearSidecars`, or `storeAdjustments`). */
export function applyAdjustmentsWrite(
  db: CatalogDatabase,
  library: number,
  write:
    | { kind: 'upsertSidecars'; sidecars: SidecarMetadata[] }
    | { kind: 'clearSidecars'; ids: string[] }
    | { kind: 'storeAdjustments'; adjustments: ParsedAdjustmentsWrite[] },
  effects: WriteEffects,
  changeNumber: number,
): void {
  switch (write.kind) {
    case 'upsertSidecars': {
      storeSidecarMetadata(db, library, write.sidecars, effects, changeNumber);
      return;
    }
    case 'clearSidecars': {
      clearSidecarMetadata(db, library, write.ids, effects, changeNumber);
      return;
    }
    case 'storeAdjustments': {
      storeParsedAdjustments(db, library, write.adjustments, effects, changeNumber);
    }
    // No default
  }
}

/**
 * Records companion `.xmp` sidecar metadata on `entry_adjustments` (marking `read_state = 0` when
 * new or changed). Changes here are synced to clients via `change_number` but do not change any
 * view row until the parsed sidecar is stored.
 */
function storeSidecarMetadata(
  db: CatalogDatabase,
  library: number,
  sidecars: SidecarMetadata[],
  effects: WriteEffects,
  changeNumber: number,
): void {
  const before = totalChanges(db);
  for (const sidecar of sidecars) {
    const entry = entryNumberOf(db, library, sidecar.id);
    if (entry === undefined) {
      continue;
    }
    upsertSidecarMetadata(db, library, entry, sidecar, changeNumber);
  }
  effects.unshown += totalChanges(db) - before;
}

/**
 * Clears sidecar adjustments for removed `.xmp` files: removes each entry's `entry_adjustments`
 * row and resets `entries.adjustments_hash` to `NULL` in the same transaction. The photo then shows
 * the rating and keywords of its own file.
 */
function clearSidecarMetadata(
  db: CatalogDatabase,
  library: number,
  ids: string[],
  effects: WriteEffects,
  changeNumber: number,
): void {
  for (const id of ids) {
    const entry = entryNumberOf(db, library, id);
    if (entry === undefined) {
      continue;
    }
    const before = totalChanges(db);
    deleteAdjustmentsOfEntry(db, entry);
    effects.unshown += totalChanges(db) - before;
    refreshSidecarTags(db, library, { entry, id }, changeNumber);
    if (setEntryAdjustmentsHash(db, entry, null, changeNumber)) {
      effects.folders.add(parentIdOf(id));
      effects.rewritten.add(entry);
    }
  }
}

/**
 * Stores parsed adjustments (or an unreadable state) in `entry_adjustments` and keeps
 * `entries.adjustments_hash` and `change_number` in sync within the same transaction. The photo then
 * shows the rating and keywords its sidecar gives.
 */
function storeParsedAdjustments(
  db: CatalogDatabase,
  library: number,
  items: ParsedAdjustmentsWrite[],
  effects: WriteEffects,
  changeNumber: number,
): void {
  for (const item of items) {
    const entry = entryNumberOf(db, library, item.id);
    if (entry === undefined) {
      continue;
    }
    const before = totalChanges(db);
    const outcome = setParsedAdjustments(db, library, entry, item, changeNumber);
    effects.unshown += totalChanges(db) - before;
    if (outcome === 'stale') {
      continue;
    }
    refreshSidecarTags(db, library, { entry, id: item.id }, changeNumber);
    const nextHash = item.readState === 1 ? item.adjustmentsHash : null;
    if (setEntryAdjustmentsHash(db, entry, nextHash, changeNumber)) {
      effects.folders.add(parentIdOf(item.id));
      effects.rewritten.add(entry);
    }
  }
}
