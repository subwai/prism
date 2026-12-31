import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entryAdjustments } from '#database/photo-index/schema';
import type { AdjustmentsSource } from '#repositories/entry-adjustments';
import { type ChangesPage, isOnPage } from '#repositories/queries/changes-page';
import { sql } from 'drizzle-orm';

/** An `entry_adjustments` row as synced from host to client during catch-up. */
export interface SyncEntryAdjustmentRow {
  entry: number;
  source: AdjustmentsSource;
  sidecarName: string | null;
  sidecarSize: number | null;
  sidecarModifiedMs: number | null;
  sidecarInode: string | null;
  readState: number;
  adjustmentsHash: string | null;
  adjustmentsJson: string | null;
  hasUnsupported: number;
  changeNumber: number;
}

/** Reads one page of changed `entry_adjustments` rows in `library` via `entry_adjustments_change`. */
export function changedEntryAdjustmentsSince(
  db: CatalogDatabase,
  library: number,
  page: ChangesPage<{ entry: number }>,
): SyncEntryAdjustmentRow[] {
  return db.all<SyncEntryAdjustmentRow>(sql`
    SELECT ${entryAdjustments.entry} AS entry,
      ${entryAdjustments.source} AS source,
      ${entryAdjustments.sidecarName} AS sidecarName,
      ${entryAdjustments.sidecarSize} AS sidecarSize,
      ${entryAdjustments.sidecarModifiedMs} AS sidecarModifiedMs,
      ${entryAdjustments.sidecarInode} AS sidecarInode,
      ${entryAdjustments.readState} AS readState,
      ${entryAdjustments.adjustmentsHash} AS adjustmentsHash,
      ${entryAdjustments.adjustmentsJson} AS adjustmentsJson,
      ${entryAdjustments.hasUnsupported} AS hasUnsupported,
      ${entryAdjustments.changeNumber} AS changeNumber
    FROM ${entryAdjustments} INDEXED BY entry_adjustments_change
    WHERE ${entryAdjustments.library} = ${library} AND ${isOnPage(entryAdjustments, ['entry'], page)}
    ORDER BY ${entryAdjustments.changeNumber}, ${entryAdjustments.entry}
    LIMIT ${page.limit}`);
}

const replaceSyncedStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT OR REPLACE INTO entry_adjustments (
      entry, library, source, sidecar_name, sidecar_size, sidecar_modified_ms, sidecar_inode,
      read_state, adjustments_hash, adjustments_json, has_unsupported, change_number
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
);

/** Writes a synced `entry_adjustments` row verbatim during client catch-up (triggers suppressed). */
export function upsertSyncedEntryAdjustment(
  db: CatalogDatabase,
  library: number,
  row: SyncEntryAdjustmentRow,
): void {
  replaceSyncedStatement(db).run(
    row.entry,
    library,
    row.source,
    row.sidecarName,
    row.sidecarSize,
    row.sidecarModifiedMs,
    row.sidecarInode,
    row.readState,
    row.adjustmentsHash,
    row.adjustmentsJson,
    row.hasUnsupported,
    row.changeNumber,
  );
}

const deleteSyncedStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    'DELETE FROM entry_adjustments WHERE library = ? AND entry = ? AND change_number < ?',
  ),
);

/** Deletes an entry's adjustments during catch-up if not re-created at or after `tombstoneChangeNumber`. */
export function deleteSyncedEntryAdjustment(
  db: CatalogDatabase,
  library: number,
  entry: number,
  tombstoneChangeNumber: number,
): boolean {
  return Number(deleteSyncedStatement(db).run(library, entry, tombstoneChangeNumber).changes) > 0;
}
