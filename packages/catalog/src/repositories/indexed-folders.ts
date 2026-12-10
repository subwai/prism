import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { indexedFolders } from '#database/photo-index/schema';
import { pathRangeInside } from '#repositories/queries/entry-ids';
import { excluded, matchAll } from '#repositories/queries/sql-helpers';
import { eq, gte, lt, type SQL, sql, type SQLWrapper } from 'drizzle-orm';

/** A folder's own times and inode, which move as entries come into or leave it. */
export interface FolderTimes {
  modifiedMs: number;
  changedMs: number;
  inode: string;
}

/** What the catalog keeps of the last full read of a folder, which a walk compares against. */
export interface LastFolderRead {
  folderId: string;
  times: FolderTimes | null;
  readMs: number | null;
}

/** The columns `lastFolderReadOf` turns into a `LastFolderRead`. */
export interface LastFolderReadRow {
  folderId: string;
  modifiedMs: number | null;
  changedMs: number | null;
  inode: string | null;
  readMs: number | null;
}

/** An `indexed_folders` membership row as synced from host to client during catch-up. */
export interface SyncIndexedFolderRow {
  directoryId: string;
  changeNumber: number;
}

const indexedColumns = {
  changedMs: indexedFolders.changedMs,
  directoryId: indexedFolders.directoryId,
  inode: indexedFolders.inode,
  modifiedMs: indexedFolders.modifiedMs,
  readMs: indexedFolders.readMs,
};

/** A row of the folder's kept times and read time as a `LastFolderRead`. */
export function lastFolderReadOf(row: LastFolderReadRow): LastFolderRead {
  const { changedMs, folderId, inode, modifiedMs, readMs } = row;
  const times =
    changedMs === null || inode === null || modifiedMs === null
      ? null
      : { changedMs, inode, modifiedMs };
  return { folderId, readMs, times };
}

/** Notes that `directoryId` was read to the end. Returns whether it was not noted already. */
export function markIndexed(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
  changeNumber = 0,
): boolean {
  const added = db
    .insert(indexedFolders)
    .values({ changeNumber, directoryId, library })
    .onConflictDoNothing()
    .returning({ directoryId: indexedFolders.directoryId })
    .all();
  return added.length > 0;
}

/** Whether `directoryId` was read to the end. */
export function isIndexed(db: CatalogDatabase, library: number, directoryId: string): boolean {
  const [row] = db
    .select({ directoryId: indexedFolders.directoryId })
    .from(indexedFolders)
    .where(
      matchAll(eq(indexedFolders.library, library), eq(indexedFolders.directoryId, directoryId)),
    )
    .all();
  return row !== undefined;
}

/** Whether `folderId` was read to the end, via the primary-key B-tree (`WITHOUT ROWID`). */
export function wasReadToEnd(library: number, folderId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM ${indexedFolders} INDEXED BY sqlite_autoindex_indexed_folders_1
    WHERE ${indexedFolders.library} = ${library} AND ${indexedFolders.directoryId} = ${folderId})`;
}

/** Keeps `times` for `directoryId` (or forgets them with `null`), never stamping `change_number`. */
export function keepFolderTimes(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
  times: FolderTimes | null,
): void {
  const { changedMs = null, inode = null, modifiedMs = null } = times ?? {};
  const kept = sql`(${indexedFolders.modifiedMs}, ${indexedFolders.changedMs}, ${indexedFolders.inode})`;
  db.update(indexedFolders)
    .set({ changedMs, inode, modifiedMs })
    .where(
      matchAll(
        eq(indexedFolders.library, library),
        eq(indexedFolders.directoryId, directoryId),
        sql`${kept} IS NOT (${modifiedMs}, ${changedMs}, ${inode})`,
      ),
    )
    .run();
}

/** Notes when the last clean read of `directoryId` began, never stamping `change_number`. */
export function markRead(db: CatalogDatabase, library: number, directoryId: string, at: number) {
  db.update(indexedFolders)
    .set({ readMs: at })
    .where(
      matchAll(eq(indexedFolders.library, library), eq(indexedFolders.directoryId, directoryId)),
    )
    .run();
}

/** What the catalog keeps of the last read of `directoryId`; see `LastFolderRead`. */
export function lastFolderRead(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): LastFolderRead {
  const [row] = db
    .select(indexedColumns)
    .from(indexedFolders)
    .where(
      matchAll(eq(indexedFolders.library, library), eq(indexedFolders.directoryId, directoryId)),
    )
    .all();
  return lastFolderReadOf({
    changedMs: row?.changedMs ?? null,
    folderId: directoryId,
    inode: row?.inode ?? null,
    modifiedMs: row?.modifiedMs ?? null,
    readMs: row?.readMs ?? null,
  });
}

/** Forgets that `directoryId`, and every folder inside it, was read to the end. */
export function unmarkIndexedInside(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): void {
  const { start, end } = pathRangeInside(directoryId);
  const inLibrary = eq(indexedFolders.library, library);
  db.delete(indexedFolders)
    .where(matchAll(inLibrary, eq(indexedFolders.directoryId, directoryId)))
    .run();
  // Separate range query so SQLite searches the index instead of scanning.
  db.delete(indexedFolders)
    .where(
      matchAll(
        inLibrary,
        gte(indexedFolders.directoryId, start),
        lt(indexedFolders.directoryId, end),
      ),
    )
    .run();
}

/** Moves indexed marks of `from` and its descendants to `to`, firing tombstones for old paths. */
export function moveIndexed(
  db: CatalogDatabase,
  library: number,
  from: string,
  to: string,
  changeNumber = 0,
): void {
  const { start, end } = pathRangeInside(from);
  const inLibrary = eq(indexedFolders.library, library);
  const selectWhere = (condition: SQL) =>
    db.select(indexedColumns).from(indexedFolders).where(condition).all();
  const rows = [
    ...selectWhere(matchAll(inLibrary, eq(indexedFolders.directoryId, from))),
    ...selectWhere(
      matchAll(
        inLibrary,
        gte(indexedFolders.directoryId, start),
        lt(indexedFolders.directoryId, end),
      ),
    ),
  ];
  if (rows.length === 0) {
    return;
  }
  unmarkIndexedInside(db, library, from);
  for (const row of rows) {
    db.insert(indexedFolders)
      .values({
        changeNumber,
        changedMs: row.changedMs,
        directoryId: `${to}${row.directoryId.slice(from.length)}`,
        inode: row.inode,
        library,
        modifiedMs: row.modifiedMs,
        readMs: row.readMs,
      })
      .onConflictDoUpdate({
        set: {
          changeNumber: excluded(indexedFolders.changeNumber),
          changedMs: excluded(indexedFolders.changedMs),
          inode: excluded(indexedFolders.inode),
          modifiedMs: excluded(indexedFolders.modifiedMs),
          readMs: excluded(indexedFolders.readMs),
        },
        target: [indexedFolders.library, indexedFolders.directoryId],
      })
      .run();
  }
}

/** Forgets which folders of `library` were read to the end. */
export function deleteIndexedFoldersOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(indexedFolders).where(eq(indexedFolders.library, library)).run();
}

/** Reads up to `limit` indexed folders changed in `(sinceChangeNumber, upToChangeNumber]`. */
export function changedIndexedFoldersSince(
  db: CatalogDatabase,
  library: number,
  options: {
    sinceChangeNumber: number;
    upToChangeNumber: number;
    after?: { changeNumber: number; directoryId: string };
    limit: number;
  },
): SyncIndexedFolderRow[] {
  const { after, limit, sinceChangeNumber, upToChangeNumber } = options;
  const lower = after
    ? sql`(${indexedFolders.changeNumber}, ${indexedFolders.directoryId}) > (${after.changeNumber}, ${after.directoryId})`
    : sql`${indexedFolders.changeNumber} > ${sinceChangeNumber}`;
  return db.all<SyncIndexedFolderRow>(sql`
    SELECT ${indexedFolders.directoryId} AS directoryId,
      ${indexedFolders.changeNumber} AS changeNumber
    FROM ${indexedFolders} INDEXED BY indexed_folders_change
    WHERE ${indexedFolders.library} = ${library}
      AND ${lower}
      AND ${indexedFolders.changeNumber} <= ${upToChangeNumber}
    ORDER BY ${indexedFolders.changeNumber}, ${indexedFolders.directoryId}
    LIMIT ${limit}`);
}

const upsertSyncedIndexedQuery = preparedOnce((db) =>
  db
    .insert(indexedFolders)
    .values({
      changeNumber: sql.placeholder('changeNumber'),
      directoryId: sql.placeholder('directoryId'),
      library: sql.placeholder('library'),
    })
    .onConflictDoUpdate({
      set: { changeNumber: excluded(indexedFolders.changeNumber) },
      target: [indexedFolders.library, indexedFolders.directoryId],
    })
    .prepare(),
);

/** Writes a synced indexed-folder mark during client catch-up. */
export function upsertSyncedIndexedFolder(
  db: CatalogDatabase,
  library: number,
  row: SyncIndexedFolderRow,
): void {
  upsertSyncedIndexedQuery(db).run({
    changeNumber: row.changeNumber,
    directoryId: row.directoryId,
    library,
  });
}

const byIndexedBeforeChange = matchAll(
  eq(indexedFolders.library, sql.placeholder('library')),
  eq(indexedFolders.directoryId, sql.placeholder('directoryId')),
  sql`${indexedFolders.changeNumber} < ${sql.placeholder('beforeChangeNumber')}`,
);

const deleteSyncedIndexedQuery = preparedOnce((db) =>
  db.delete(indexedFolders).where(byIndexedBeforeChange).prepare(),
);

/** Deletes an indexed-folder mark during client catch-up if older than `tombstoneChangeNumber`. */
export function deleteSyncedIndexedFolder(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
  tombstoneChangeNumber: number,
): boolean {
  const { changes } = deleteSyncedIndexedQuery(db).run({
    beforeChangeNumber: tombstoneChangeNumber,
    directoryId,
    library,
  });
  return Number(changes) > 0;
}
