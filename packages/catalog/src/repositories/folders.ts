import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { folders, indexedFolders } from '#database/photo-index/schema';
import {
  type LastFolderRead,
  lastFolderReadOf,
  type LastFolderReadRow,
} from '#repositories/indexed-folders';
import { parentKey } from '#repositories/queries/codes';
import { folderAndInside, pathRangeInside } from '#repositories/queries/entry-ids';
import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';

const atPlaceholderPath = and(
  eq(folders.library, sql.placeholder('library')),
  eq(folders.path, sql.placeholder('path')),
);

const folderQuery = preparedOnce((db) =>
  db.select({ folder: folders.folder }).from(folders).where(atPlaceholderPath).prepare(),
);

const addFolderQuery = preparedOnce((db) =>
  db
    .insert(folders)
    .values({
      changeNumber: sql.placeholder('changeNumber'),
      key: sql.placeholder('key'),
      library: sql.placeholder('library'),
      path: sql.placeholder('path'),
    })
    .returning({ folder: folders.folder })
    .prepare(),
);

/**
 * The number of the folder at `folderId`, which entries in it are kept by, added without a row
 * if the catalog has none, as for the library's own folder, or one whose row is not in yet:
 * the triggers on `entries` give it its row when that comes. A folder the catalog has is only
 * read, so listing what it has changes nothing.
 */
export function folderNumber(
  db: CatalogDatabase,
  library: number,
  folderId: string,
  changeNumber = 0,
): number {
  const known = folderQuery(db).get({ library, path: folderId });
  if (known) {
    return known.folder;
  }
  const added = addFolderQuery(db).get({
    changeNumber,
    key: parentKey(folderId),
    library,
    path: folderId,
  });
  if (!added) {
    throw new Error('The catalog returned no row for a folder.');
  }
  return added.folder;
}

/** Whether the catalog keeps a folder at `folderId` or inside it, with a row or without. */
export function holdsFolder(db: CatalogDatabase, library: number, folderId: string): boolean {
  const row = db.get<{ found: number }>(
    sql`SELECT EXISTS ${folderAndInside(library, folderId)} AS found`,
  );
  return row?.found === 1;
}

/**
 * Moves the folder at `from`, and every folder inside it, to `to`, as it was renamed or moved:
 * each one's path and key start with `to`'s in place of `from`'s, and each keeps its number, so
 * the entries kept by it stay as they are. Two statements, as SQLite would scan every folder
 * rather than search for either of two.
 */
export function moveFolders(
  db: CatalogDatabase,
  library: number,
  from: string,
  to: string,
  changeNumber = 0,
): void {
  const fromKey = parentKey(from);
  const moved = {
    changeNumber,
    key: sql`${parentKey(to)} || substr(${folders.key}, length(${fromKey}) + 1)`,
    path: sql`${to} || substr(${folders.path}, length(${from}) + 1)`,
  };
  const { start, end } = pathRangeInside(from);
  db.update(folders)
    .set(moved)
    .where(and(eq(folders.library, library), eq(folders.path, from)))
    .run();
  db.update(folders)
    .set(moved)
    .where(and(eq(folders.library, library), gte(folders.path, start), lt(folders.path, end)))
    .run();
}

/** The folders the catalog has rows for inside `directoryId`, however deep. */
export function foldersInside(db: CatalogDatabase, library: number, directoryId: string): string[] {
  const { start, end } = pathRangeInside(directoryId);
  // IDs at the top of the library have no `./` before them.
  const range = directoryId === '.' ? [] : [gte(folders.path, start), lt(folders.path, end)];
  return db
    .select({ path: folders.path })
    .from(folders)
    .where(and(eq(folders.library, library), ...range, isNotNull(folders.entry)))
    .all()
    .map((row) => row.path);
}

/**
 * The folders the catalog has rows for inside `directoryId`, however deep, each with what it
 * keeps of its last read; see `LastFolderRead`. One query, rather than one per folder: about
 * 25 ms for 43,000 folders. It searches `folders` by path, and `indexed_folders` by its key, as
 * that table is kept in the order of its key, which SQLite names
 * `sqlite_autoindex_indexed_folders_1`.
 */
export function lastReadsOfFoldersInside(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): LastFolderRead[] {
  const { start, end } = pathRangeInside(directoryId);
  // IDs at the top of the library have no `./` before them.
  const range =
    directoryId === '.' ? sql`` : sql`AND ${folders.path} >= ${start} AND ${folders.path} < ${end}`;
  return db
    .all<LastFolderReadRow>(
      sql`SELECT ${folders.path} AS folderId, ${indexedFolders.modifiedMs} AS modifiedMs,
          ${indexedFolders.changedMs} AS changedMs, ${indexedFolders.inode} AS inode,
          ${indexedFolders.readMs} AS readMs
        FROM ${folders} INDEXED BY folders_path
        LEFT JOIN ${indexedFolders} INDEXED BY sqlite_autoindex_indexed_folders_1
          ON ${indexedFolders.library} = ${folders.library}
          AND ${indexedFolders.directoryId} = ${folders.path}
        WHERE ${folders.library} = ${library} ${range} AND ${folders.entry} IS NOT NULL`,
    )
    .map((row) => lastFolderReadOf(row));
}

/** Deletes every folder of `library`. */
export function deleteFoldersOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(folders).where(eq(folders.library, library)).run();
}

/** A `folders` row as synced from host to client during catch-up, preserving host folder IDs. */
export interface SyncFolderRow {
  folder: number;
  path: string;
  key: string;
  entry: number | null;
  changeNumber: number;
}

/**
 * Reads up to `limit` folders of `library` changed after `sinceChangeNumber` (and up to
 * `upToChangeNumber`) through `folders_change`, resuming after `after` if given.
 */
export function changedFoldersSince(
  db: CatalogDatabase,
  library: number,
  options: {
    sinceChangeNumber: number;
    upToChangeNumber: number;
    after?: { changeNumber: number; folder: number };
    limit: number;
  },
): SyncFolderRow[] {
  const { after, limit, sinceChangeNumber, upToChangeNumber } = options;
  const lower = after
    ? sql`(${folders.changeNumber}, ${folders.folder}) > (${after.changeNumber}, ${after.folder})`
    : sql`${folders.changeNumber} > ${sinceChangeNumber}`;
  return db.all<SyncFolderRow>(sql`
    SELECT ${folders.folder} AS folder, ${folders.path} AS path, ${folders.key} AS key,
      ${folders.entry} AS entry, ${folders.changeNumber} AS changeNumber
    FROM ${folders} INDEXED BY folders_change
    WHERE ${folders.library} = ${library}
      AND ${lower}
      AND ${folders.changeNumber} <= ${upToChangeNumber}
    ORDER BY ${folders.changeNumber}, ${folders.folder}
    LIMIT ${limit}`);
}

const replaceSyncedFolderStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT OR REPLACE INTO folders (folder, library, path, key, entry, change_number)
    VALUES (?, ?, ?, ?, ?, ?)`,
  ),
);

/** Writes a host folder row verbatim during client catch-up, preserving its host folder ID. */
export function upsertSyncedFolder(db: CatalogDatabase, library: number, row: SyncFolderRow): void {
  replaceSyncedFolderStatement(db).run(
    row.folder,
    library,
    row.path,
    row.key,
    row.entry,
    row.changeNumber,
  );
}

const folderPathQuery = preparedOnce((db) =>
  db
    .select({ path: folders.path })
    .from(folders)
    .where(eq(folders.folder, sql.placeholder('folder')))
    .prepare(),
);

/** The path of the folder with host number `folder`, if it is here. */
export function pathOfFolder(db: CatalogDatabase, folder: number): string | null {
  return folderPathQuery(db).get({ folder })?.path ?? null;
}

const byFolderBeforeChange = and(
  eq(folders.folder, sql.placeholder('folder')),
  sql`${folders.changeNumber} < ${sql.placeholder('beforeChangeNumber')}`,
);

const deleteSyncedFolderQuery = preparedOnce((db) =>
  db.delete(folders).where(byFolderBeforeChange).prepare(),
);

/**
 * Deletes a folder by host folder ID during client catch-up (with triggers suppressed) if it has
 * not been replaced by a row at or after `tombstoneChangeNumber`.
 */
export function deleteSyncedFolder(
  db: CatalogDatabase,
  folder: number,
  tombstoneChangeNumber: number,
): boolean {
  const { changes } = deleteSyncedFolderQuery(db).run({
    beforeChangeNumber: tombstoneChangeNumber,
    folder,
  });
  return Number(changes) > 0;
}
