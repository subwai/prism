import type { CatalogDatabase } from '#database/catalog-database';
import { removedRows } from '#database/photo-index/schema';
import { eq, sql } from 'drizzle-orm';

/** How long tombstones stay in `removed_rows` so offline clients can catch up without a snapshot. */
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** The synced entity types that record tombstones when deleted. */
export type RemovedEntityKind =
  | 'entry'
  | 'folder'
  | 'entry_tag'
  | 'folder_rating'
  | 'indexed_folder';

/** A tombstone recorded in `removed_rows`. */
export interface SyncRemovedRow {
  id: number;
  entityKind: RemovedEntityKind;
  entityKey: string;
  changeNumber: number;
  removedAt: number;
}

/**
 * Reads up to `limit` tombstones recorded after `sinceChangeNumber` (and up to `upToChangeNumber`)
 * through `removed_rows_change`, resuming after `after` if given.
 */
export function removedRowsSince(
  db: CatalogDatabase,
  library: number,
  options: {
    sinceChangeNumber: number;
    upToChangeNumber: number;
    after?: { changeNumber: number; id: number };
    limit: number;
  },
): SyncRemovedRow[] {
  const { after, limit, sinceChangeNumber, upToChangeNumber } = options;
  const lower = after
    ? sql`(${removedRows.changeNumber}, ${removedRows.id}) > (${after.changeNumber}, ${after.id})`
    : sql`${removedRows.changeNumber} > ${sinceChangeNumber}`;
  return db.all<SyncRemovedRow>(sql`
    SELECT ${removedRows.id} AS id, ${removedRows.entityKind} AS entityKind,
      ${removedRows.entityKey} AS entityKey, ${removedRows.changeNumber} AS changeNumber,
      ${removedRows.removedAt} AS removedAt
    FROM ${removedRows} INDEXED BY removed_rows_change
    WHERE ${removedRows.library} = ${library}
      AND ${lower}
      AND ${removedRows.changeNumber} <= ${upToChangeNumber}
    ORDER BY ${removedRows.changeNumber}, ${removedRows.id}
    LIMIT ${limit}`);
}

/**
 * Highest `change_number` among tombstones older than `cutoffMs`, read through
 * `removed_rows_removed_at`, or `null` if no tombstones are old enough to prune.
 */
export function maxPrunableChangeNumber(db: CatalogDatabase, cutoffMs: number): number | null {
  const row = db.get<{ maxChange: number | null }>(sql`
    SELECT max(${removedRows.changeNumber}) AS maxChange
    FROM ${removedRows} INDEXED BY removed_rows_removed_at
    WHERE ${removedRows.removedAt} < ${cutoffMs}`);
  return row?.maxChange ?? null;
}

/** Deletes tombstones older than `cutoffMs`, returning how many were removed. */
export function deleteRemovedRowsBefore(db: CatalogDatabase, cutoffMs: number): number {
  const { changes } = db.run(sql`
    DELETE FROM ${removedRows} INDEXED BY removed_rows_removed_at
    WHERE ${removedRows.removedAt} < ${cutoffMs}`);
  return Number(changes);
}

/** Whether `removed_rows` has any tombstone for `library` stamped with `changeNumber`. */
export function hasRemovedRowsAtChange(
  db: CatalogDatabase,
  library: number,
  changeNumber: number,
): boolean {
  const row = db.get<{ found: number }>(sql`
    SELECT 1 AS found
    FROM ${removedRows} INDEXED BY removed_rows_change
    WHERE ${removedRows.library} = ${library} AND ${removedRows.changeNumber} = ${changeNumber}
    LIMIT 1`);
  return row?.found === 1;
}

/** Deletes all tombstones belonging to `library`. */
export function deleteRemovedRowsOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(removedRows).where(eq(removedRows.library, library)).run();
}
