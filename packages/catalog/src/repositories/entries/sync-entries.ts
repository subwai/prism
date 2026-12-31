import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entries, folders } from '#database/photo-index/schema';
import { type ChangesPage, isOnPage } from '#repositories/queries/changes-page';
import { KIND_CODES } from '#repositories/queries/codes';
import { matchAll } from '#repositories/queries/sql-helpers';
import { eq, sql } from 'drizzle-orm';

/** A full `entries` row as synced from host to client during catch-up, preserving host IDs. */
export interface SyncEntryRow {
  entry: number;
  parent: number;
  name: string;
  nameKey: string;
  nameFold: string;
  kind: number;
  grp: number;
  size: number | null;
  createdMs: number | null;
  modifiedMs: number | null;
  accessedMs: number | null;
  exifRead: number;
  takenMs: number | null;
  camera: string | null;
  lens: string | null;
  exif: string | null;
  rating: number | null;
  inode: string | null;
  hasEntries: number | null;
  hasSubfolders: number | null;
  covers: string | null;
  likeCount: number | null;
  viewCount: number | null;
  approvalPercent: number | null;
  changeNumber: number;
  /** 1 if the last stamped change updated only photo details; 0 for file/folder changes. */
  detailsOnly: number;
  /** Short SHA-256 hex digest of active Lightroom visual adjustments; `null` when unedited. */
  adjustmentsHash?: string | null;
}

/** Reads one page of the changed entries of `library`, through `entries_change`. */
export function changedEntriesSince(
  db: CatalogDatabase,
  library: number,
  page: ChangesPage<{ entry: number }>,
): SyncEntryRow[] {
  return db.all<SyncEntryRow>(sql`
    SELECT ${entries.entry} AS entry, ${entries.parent} AS parent, ${entries.name} AS name,
      ${entries.nameKey} AS nameKey, ${entries.nameFold} AS nameFold, ${entries.kind} AS kind,
      ${entries.grp} AS grp, ${entries.size} AS size, ${entries.createdMs} AS createdMs,
      ${entries.modifiedMs} AS modifiedMs, ${entries.accessedMs} AS accessedMs,
      ${entries.exifRead} AS exifRead, ${entries.takenMs} AS takenMs, ${entries.camera} AS camera,
      ${entries.lens} AS lens, ${entries.exif} AS exif, ${entries.rating} AS rating,
      ${entries.inode} AS inode, ${entries.hasEntries} AS hasEntries,
      ${entries.hasSubfolders} AS hasSubfolders, ${entries.covers} AS covers,
      ${entries.likeCount} AS likeCount, ${entries.viewCount} AS viewCount,
      ${entries.approvalPercent} AS approvalPercent, ${entries.changeNumber} AS changeNumber,
      ${entries.detailsOnly} AS detailsOnly, ${entries.adjustmentsHash} AS adjustmentsHash
    FROM ${entries} INDEXED BY entries_change
    WHERE ${entries.library} = ${library}
      AND ${isOnPage(entries, ['entry'], page)}
    ORDER BY ${entries.changeNumber}, ${entries.entry}
    LIMIT ${page.limit}`);
}

/**
 * Counts non-details-only entry changes in `library` after `sinceChangeNumber` through the
 * covering `entries_structural_change` partial index, stopping once `cap` is reached so deciding
 * between catch-up and a fresh snapshot stays bounded.
 */
export function countStructuralEntryChangesSince(
  db: CatalogDatabase,
  library: number,
  sinceChangeNumber: number,
  cap: number,
): number {
  const row = db.get<{ count: number }>(sql`
    SELECT count(*) AS count FROM (
      SELECT 1 FROM ${entries} INDEXED BY entries_structural_change
      WHERE ${entries.library} = ${library}
        AND ${entries.changeNumber} > ${sinceChangeNumber}
        AND ${entries.detailsOnly} = 0
      LIMIT ${cap}
    )`);
  return row?.count ?? 0;
}

/**
 * The folders holding photos or videos whose rows changed after `sinceChangeNumber`, found
 * through `entries_change`, so the work grows with what changed, not with the library.
 */
export function foldersWithMediaChangedSince(
  db: CatalogDatabase,
  library: number,
  sinceChangeNumber: number,
): string[] {
  return db
    .all<{ path: string }>(sql`
      SELECT ${folders.path} AS path FROM ${folders}
      WHERE ${folders.folder} IN (
        SELECT DISTINCT ${entries.parent} FROM ${entries} INDEXED BY entries_change
        WHERE ${entries.library} = ${library}
          AND ${entries.changeNumber} > ${sinceChangeNumber}
          AND ${entries.kind} IN (${KIND_CODES.image}, ${KIND_CODES.video}))`)
    .map((row) => row.path);
}

const byEntryNumber = eq(entries.entry, sql.placeholder('entry'));
const byEntryBeforeChange = matchAll(
  byEntryNumber,
  sql`${entries.changeNumber} < ${sql.placeholder('beforeChangeNumber')}`,
);

const entryExistsQuery = preparedOnce((db) =>
  db.select({ entry: entries.entry }).from(entries).where(byEntryNumber).prepare(),
);

const entryFolderQuery = preparedOnce((db) =>
  db
    .select({ folder: folders.folder, path: folders.path })
    .from(entries)
    .innerJoin(folders, eq(folders.folder, entries.parent))
    .where(byEntryNumber)
    .prepare(),
);

/** What the local catalog held of an entry before catch-up overwrites it. */
export interface SyncedEntryBefore {
  adjustmentsHash: string | null;
  inode: string | null;
  kind: number;
  modifiedMs: number | null;
  name: string;
  parent: number;
  size: number | null;
}

const syncedEntryBeforeQuery = preparedOnce((db) =>
  db
    .select({
      adjustmentsHash: entries.adjustmentsHash,
      inode: entries.inode,
      kind: entries.kind,
      modifiedMs: entries.modifiedMs,
      name: entries.name,
      parent: entries.parent,
      size: entries.size,
    })
    .from(entries)
    .where(byEntryNumber)
    .prepare(),
);

/** The folder that holds the entry with host number `entry`, by number and path, if it is here. */
export function folderOfEntry(
  db: CatalogDatabase,
  entry: number,
): { folder: number; path: string } | null {
  return entryFolderQuery(db).get({ entry }) ?? null;
}

/** Whether an entry row with host number `entry` currently exists in `entries`. */
export function hasEntryNumber(db: CatalogDatabase, entry: number): boolean {
  return entryExistsQuery(db).get({ entry }) !== undefined;
}

/** What the local catalog holds for host number `entry` before a catch-up row replaces it. */
export function syncedEntryBefore(db: CatalogDatabase, entry: number): SyncedEntryBefore | null {
  return syncedEntryBeforeQuery(db).get({ entry }) ?? null;
}

const replaceSyncedEntryStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT OR REPLACE INTO entries (
      entry, library, parent, name, name_key, name_fold, kind, grp,
      size, created_ms, modified_ms, accessed_ms, exif_read, taken_ms,
      camera, lens, exif, rating, inode, has_entries, has_subfolders,
      covers, like_count, view_count, approval_percent, change_number, details_only,
      adjustments_hash
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?
    )`,
  ),
);

/**
 * Writes a host entry row verbatim during client catch-up (with triggers suppressed), preserving
 * the host's `entry` number and folder tile columns without recomputing tiles locally.
 */
export function upsertSyncedEntry(db: CatalogDatabase, library: number, row: SyncEntryRow): void {
  replaceSyncedEntryStatement(db).run(
    row.entry,
    library,
    row.parent,
    row.name,
    row.nameKey,
    row.nameFold,
    row.kind,
    row.grp,
    row.size,
    row.createdMs,
    row.modifiedMs,
    row.accessedMs,
    row.exifRead,
    row.takenMs,
    row.camera,
    row.lens,
    row.exif,
    row.rating,
    row.inode,
    row.hasEntries,
    row.hasSubfolders,
    row.covers,
    row.likeCount,
    row.viewCount,
    row.approvalPercent,
    row.changeNumber,
    row.detailsOnly,
    row.adjustmentsHash ?? null,
  );
}

const deleteSyncedEntryQuery = preparedOnce((db) =>
  db.delete(entries).where(byEntryBeforeChange).prepare(),
);

/**
 * Deletes an entry by host entry number during client catch-up (with triggers suppressed) if it
 * has not been replaced by a row at or after `tombstoneChangeNumber`. Returns whether it deleted.
 */
export function deleteSyncedEntry(
  db: CatalogDatabase,
  entry: number,
  tombstoneChangeNumber: number,
): boolean {
  const { changes } = deleteSyncedEntryQuery(db).run({
    beforeChangeNumber: tombstoneChangeNumber,
    entry,
  });
  return Number(changes) > 0;
}
