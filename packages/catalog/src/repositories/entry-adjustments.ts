import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entries, entryAdjustments, folders } from '#database/photo-index/schema';
import { DETAILS_CODES } from '#repositories/queries/codes';
import { matchAll, selectionOf } from '#repositories/queries/sql-helpers';
import { joinEntryId, placeOf } from '@prism/shared';
import { eq, gt, sql } from 'drizzle-orm';

export { sidecarsInFolder } from '#repositories/folder-sidecars';
export {
  changedEntryAdjustmentsSince,
  deleteSyncedEntryAdjustment,
  type SyncEntryAdjustmentRow,
  upsertSyncedEntryAdjustment,
} from '#repositories/sync-entry-adjustments';

/** Where a photo's Lightroom adjustments came from. */
export type AdjustmentsSource = 'sidecar' | 'embedded' | 'none';
/** How far reading a photo's adjustments got: 0 unread, 1 read, 2 unreadable. */
export type AdjustmentsReadState = 0 | 1 | 2;
/** Outcome of storing parsed adjustments on an `entry_adjustments` row. */
export type AdjustmentsWriteOutcome = 'updated' | 'unchanged' | 'stale';

/** Sidecar `.xmp` file metadata paired with a photo during a folder read or watcher event. */
export interface SidecarMetadata {
  /** Entry ID of the paired photo, e.g. `'Trips/IMG_0001.CR3'`. */
  id: string;
  /** Exact filename of the companion `.xmp` sidecar on disk, e.g. `'IMG_0001.xmp'`. */
  sidecarName: string;
  sidecarSize: number;
  sidecarModifiedMs: number;
  sidecarInode: string | null;
}

/** A photo whose adjustments have yet to be read, paired with its entry ID and sidecar metadata. */
export interface UnreadAdjustments {
  entry: number;
  id: string;
  source: AdjustmentsSource;
  sidecarName: string | null;
  sidecarSize: number | null;
  sidecarModifiedMs: number | null;
  sidecarInode: string | null;
}

/** Stored adjustments row for one photo, used by the worker, Prism Host, and Info panel. */
export interface EntryAdjustmentsRow {
  entry: number;
  source: AdjustmentsSource;
  sidecarName: string | null;
  sidecarSize: number | null;
  sidecarModifiedMs: number | null;
  sidecarInode: string | null;
  readState: AdjustmentsReadState;
  adjustmentsHash: string | null;
  adjustmentsJson: string | null;
  hasUnsupported: boolean;
}

/** Parsed adjustments (or an unreadable result) to store for a photo. */
export interface ParsedAdjustmentsWrite {
  /** Entry ID of the photo, e.g. `'Trips/IMG_0001.CR3'`. */
  id: string;
  source: AdjustmentsSource;
  /** For `'sidecar'`, the size and modified time that were read, guarding against stale writes. */
  sidecarSize?: number | null;
  sidecarModifiedMs?: number | null;
  /** `1` when parsed cleanly, `2` when the XMP could not be read or parsed. */
  readState: 1 | 2;
  adjustmentsHash: string | null;
  adjustmentsJson: string | null;
  hasUnsupported: boolean;
}

type RawAdjustmentsRow = Omit<EntryAdjustmentsRow, 'hasUnsupported' | 'readState' | 'source'> & {
  hasUnsupported: number;
  readState: number;
  source: string;
};

function adjustmentsRowOf(row: RawAdjustmentsRow): EntryAdjustmentsRow {
  return {
    ...row,
    hasUnsupported: row.hasUnsupported === 1,
    readState: row.readState as AdjustmentsReadState,
    source: row.source as AdjustmentsSource,
  };
}

const adjustmentColumns = {
  adjustmentsHash: entryAdjustments.adjustmentsHash,
  adjustmentsJson: entryAdjustments.adjustmentsJson,
  entry: entryAdjustments.entry,
  hasUnsupported: entryAdjustments.hasUnsupported,
  readState: entryAdjustments.readState,
  sidecarInode: entryAdjustments.sidecarInode,
  sidecarModifiedMs: entryAdjustments.sidecarModifiedMs,
  sidecarName: entryAdjustments.sidecarName,
  sidecarSize: entryAdjustments.sidecarSize,
  source: entryAdjustments.source,
};
const adjustmentSelection = selectionOf(adjustmentColumns);
// Literal condition so SQLite proves it matches `entry_adjustments_unread`'s `WHERE read_state = 0`.
const isUnreadAdjustments = sql`${entryAdjustments.readState} = ${sql.raw(String(DETAILS_CODES.unread))}`;

const upsertSidecarStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT INTO entry_adjustments (
      entry, library, source, sidecar_name, sidecar_size, sidecar_modified_ms, sidecar_inode,
      read_state, has_unsupported, change_number
    ) VALUES (?, ?, 'sidecar', ?, ?, ?, ?, 0, 0, ?)
    ON CONFLICT (entry) DO UPDATE SET
      source = excluded.source, sidecar_name = excluded.sidecar_name,
      sidecar_size = excluded.sidecar_size, sidecar_modified_ms = excluded.sidecar_modified_ms,
      sidecar_inode = excluded.sidecar_inode, change_number = excluded.change_number,
      read_state = iif(
        entry_adjustments.source = 'sidecar' AND entry_adjustments.sidecar_name IS excluded.sidecar_name
          AND entry_adjustments.sidecar_size IS excluded.sidecar_size
          AND entry_adjustments.sidecar_modified_ms IS excluded.sidecar_modified_ms,
        entry_adjustments.read_state, 0)
    WHERE NOT (entry_adjustments.source = 'sidecar' AND entry_adjustments.sidecar_name IS excluded.sidecar_name
      AND entry_adjustments.sidecar_size IS excluded.sidecar_size
      AND entry_adjustments.sidecar_modified_ms IS excluded.sidecar_modified_ms
      AND entry_adjustments.sidecar_inode IS excluded.sidecar_inode)`,
  ),
);

/** Records or updates companion `.xmp` sidecar metadata; stamps nothing when unchanged. */
export function upsertSidecarMetadata(
  db: CatalogDatabase,
  library: number,
  entry: number,
  { sidecarInode, sidecarModifiedMs, sidecarName, sidecarSize }: Omit<SidecarMetadata, 'id'>,
  changeNumber = 0,
): boolean {
  const args = [
    entry,
    library,
    sidecarName,
    sidecarSize,
    sidecarModifiedMs,
    sidecarInode,
    changeNumber,
  ];
  return Number(upsertSidecarStatement(db).run(...args).changes) > 0;
}

const updateSidecarParsedStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `UPDATE entry_adjustments
    SET read_state = ?, adjustments_hash = ?, adjustments_json = ?, has_unsupported = ?, change_number = ?
    WHERE entry = ? AND source = 'sidecar'
      AND (? = 0 OR (sidecar_size IS ? AND sidecar_modified_ms IS ?))
      AND NOT (read_state = ? AND adjustments_hash IS ? AND adjustments_json IS ? AND has_unsupported = ?)`,
  ),
);

const sidecarMatchesStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `SELECT entry FROM entry_adjustments WHERE entry = ? AND source = 'sidecar'
      AND (? = 0 OR (sidecar_size IS ? AND sidecar_modified_ms IS ?))`,
  ),
);

const upsertNonSidecarParsedStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT INTO entry_adjustments (
      entry, library, source, sidecar_name, sidecar_size, sidecar_modified_ms, sidecar_inode,
      read_state, adjustments_hash, adjustments_json, has_unsupported, change_number
    ) VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?)
    ON CONFLICT (entry) DO UPDATE SET
      source = excluded.source, sidecar_name = NULL, sidecar_size = NULL,
      sidecar_modified_ms = NULL, sidecar_inode = NULL, read_state = excluded.read_state,
      adjustments_hash = excluded.adjustments_hash, adjustments_json = excluded.adjustments_json,
      has_unsupported = excluded.has_unsupported, change_number = excluded.change_number
    WHERE entry_adjustments.source <> 'sidecar' AND NOT (
      entry_adjustments.source IS excluded.source AND entry_adjustments.read_state = excluded.read_state
      AND entry_adjustments.adjustments_hash IS excluded.adjustments_hash
      AND entry_adjustments.adjustments_json IS excluded.adjustments_json
      AND entry_adjustments.has_unsupported = excluded.has_unsupported)`,
  ),
);

/** Stores parsed adjustments (or unreadable state); guards sidecar writes against stale stats. */
export function setParsedAdjustments(
  db: CatalogDatabase,
  library: number,
  entry: number,
  parsed: Omit<ParsedAdjustmentsWrite, 'id'>,
  changeNumber = 0,
): AdjustmentsWriteOutcome {
  const unsupported = parsed.hasUnsupported ? 1 : 0;
  const { adjustmentsHash: hash, adjustmentsJson: json, readState, source } = parsed;
  if (source === 'sidecar') {
    const guarded =
      parsed.sidecarSize !== undefined || parsed.sidecarModifiedMs !== undefined ? 1 : 0;
    const guard = [entry, guarded, parsed.sidecarSize ?? null, parsed.sidecarModifiedMs ?? null];
    const values = [readState, hash, json, unsupported];
    if (
      Number(
        updateSidecarParsedStatement(db).run(...values, changeNumber, ...guard, ...values).changes,
      ) > 0
    ) {
      return 'updated';
    }
    return sidecarMatchesStatement(db).get(...guard) ? 'unchanged' : 'stale';
  }
  const args = [entry, library, source, readState, hash, json, unsupported, changeNumber];
  if (Number(upsertNonSidecarParsedStatement(db).run(...args).changes) > 0) {
    return 'updated';
  }
  return sidecarMatchesStatement(db).get(entry, 0, null, null) ? 'stale' : 'unchanged';
}

type UnreadAdjustmentsRow = Omit<UnreadAdjustments, 'id' | 'source'> & {
  name: string;
  parentId: string;
  source: string;
};

/** Up to `limit` unread adjustments rows after `after`, read through `entry_adjustments_unread`. */
export function unreadAdjustmentsAfter(
  db: CatalogDatabase,
  library: number,
  after: number,
  limit: number,
): UnreadAdjustments[] {
  return db
    .all<UnreadAdjustmentsRow>(sql`
      SELECT ${entryAdjustments.entry} AS entry, ${entries.name} AS name,
        ${folders.path} AS parentId, ${entryAdjustments.source} AS source,
        ${entryAdjustments.sidecarName} AS sidecarName, ${entryAdjustments.sidecarSize} AS sidecarSize,
        ${entryAdjustments.sidecarModifiedMs} AS sidecarModifiedMs,
        ${entryAdjustments.sidecarInode} AS sidecarInode
      FROM ${entryAdjustments} INDEXED BY entry_adjustments_unread
      JOIN ${entries} ON ${entries.entry} = ${entryAdjustments.entry}
      JOIN ${folders} ON ${folders.folder} = ${entries.parent}
      WHERE ${matchAll(eq(entryAdjustments.library, library), isUnreadAdjustments, gt(entryAdjustments.entry, after))}
      ORDER BY ${entryAdjustments.entry} LIMIT ${limit}`)
    .map((row) => ({
      entry: row.entry,
      id: joinEntryId(row.parentId, row.name),
      sidecarInode: row.sidecarInode,
      sidecarModifiedMs: row.sidecarModifiedMs,
      sidecarName: row.sidecarName,
      sidecarSize: row.sidecarSize,
      source: row.source as AdjustmentsSource,
    }));
}

const byEntry = eq(entryAdjustments.entry, sql.placeholder('entry'));
const adjustmentsByNumberQuery = preparedOnce((db) =>
  db.select(adjustmentColumns).from(entryAdjustments).where(byEntry).prepare(),
);

/** Reads one entry's `entry_adjustments` row by numeric `entry` primary key, or `null`. */
export function entryAdjustmentsByNumber(
  db: CatalogDatabase,
  entry: number,
): EntryAdjustmentsRow | null {
  const row = adjustmentsByNumberQuery(db).get({ entry });
  return row ? adjustmentsRowOf(row) : null;
}

/** Reads one entry's `entry_adjustments` row by entry ID via `folders_path` and `entries_name`. */
export function entryAdjustmentsAt(
  db: CatalogDatabase,
  library: number,
  id: string,
): EntryAdjustmentsRow | null {
  const { name, parentId } = placeOf(id);
  const row = db.get<RawAdjustmentsRow>(sql`
    SELECT ${adjustmentSelection}
    FROM ${folders} INDEXED BY folders_path
    JOIN ${entries} INDEXED BY entries_name
      ON ${entries.parent} = ${folders.folder} AND ${entries.name} = ${name}
    JOIN ${entryAdjustments} ON ${entryAdjustments.entry} = ${entries.entry}
    WHERE ${folders.library} = ${library} AND ${folders.path} = ${parentId}`);
  return row ? adjustmentsRowOf(row) : null;
}

const deleteByEntryStatement = preparedOnce((db) =>
  prepareStatement(db, 'DELETE FROM entry_adjustments WHERE entry = ?'),
);

/** Deletes the `entry_adjustments` row for `entry`, returning whether one was removed. */
export function deleteAdjustmentsOfEntry(db: CatalogDatabase, entry: number): boolean {
  return Number(deleteByEntryStatement(db).run(entry).changes) > 0;
}

/** Deletes every `entry_adjustments` row belonging to `library`. */
export function deleteAdjustmentsOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(entryAdjustments).where(eq(entryAdjustments.library, library)).run();
}
