import type { CatalogDatabase } from '#database/catalog-database';
import { indexedFolders } from '#database/photo-index/schema';
import { pathRangeInside } from '#repositories/queries/entry-ids';
import { matchAll } from '#repositories/queries/sql-helpers';
import { eq, gte, lt, type SQL, sql, type SQLWrapper } from 'drizzle-orm';

// A file's inode is its number on its disk, which a rename or move keeps.

/**
 * A folder's own times and inode, which move as an entry comes into it, leaves it or is renamed in
 * it, so a folder whose folder times are as a read stored them holds what that read found, but for
 * files rewritten in place. The change time moves too as a tool sets the folder's times back.
 */
export interface FolderTimes {
  modifiedMs: number;
  changedMs: number;
  inode: string;
}

/**
 * What the catalog keeps of the last read of a folder that got to the end with nothing failing,
 * which a walk compares the folder against.
 */
export interface LastFolderRead {
  folderId: string;
  /** How the folder was as that read began; `null` if there was no such read. */
  times: FolderTimes | null;
  /** When that read began; `null` if there was no such read. */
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

/** A row of the folder's kept times and read time as a `LastFolderRead`. */
export function lastFolderReadOf(row: LastFolderReadRow): LastFolderRead {
  const { changedMs, folderId, inode, modifiedMs, readMs } = row;
  // Kept or forgotten together, so one missing is all missing.
  const times =
    changedMs === null || inode === null || modifiedMs === null
      ? null
      : { changedMs, inode, modifiedMs };
  return { folderId, readMs, times };
}

/**
 * Notes that `directoryId` was read to the end, so its rows are all it holds. Returns whether it
 * was not noted already.
 */
export function markIndexed(db: CatalogDatabase, library: number, directoryId: string): boolean {
  const added = db
    .insert(indexedFolders)
    .values({ directoryId, library })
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

/**
 * Whether the folder at `folderId`, an ID the query works out, was read to the end, so a query
 * can say it for each folder it reads. Asking once per folder instead took 9 ms for a folder of
 * 1,441 subfolders. The table is `WITHOUT ROWID`, kept in the order of its key, which SQLite
 * names `sqlite_autoindex_indexed_folders_1`, so the search goes straight to the folder's row.
 */
export function wasReadToEnd(library: number, folderId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM ${indexedFolders} INDEXED BY sqlite_autoindex_indexed_folders_1
    WHERE ${indexedFolders.library} = ${library} AND ${indexedFolders.directoryId} = ${folderId})`;
}

/**
 * Keeps `times` as how `directoryId` was when last read to the end with nothing failing, or
 * forgets it with `null`. Only a folder noted as read has one.
 */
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
        // Left as it is if it holds `times` already, so the write changes no row, which views
        // would be made again for.
        sql`${kept} IS NOT (${modifiedMs}, ${changedMs}, ${inode})`,
      ),
    )
    .run();
}

/**
 * Notes that the read of `directoryId` that began at `at` got to the end with nothing failing,
 * as its folder times say. A failed read leaves it, as the folder was still read in full then.
 */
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
    .select({
      changedMs: indexedFolders.changedMs,
      inode: indexedFolders.inode,
      modifiedMs: indexedFolders.modifiedMs,
      readMs: indexedFolders.readMs,
    })
    .from(indexedFolders)
    .where(
      matchAll(eq(indexedFolders.library, library), eq(indexedFolders.directoryId, directoryId)),
    )
    .all();
  return lastFolderReadOf({
    changedMs: null,
    inode: null,
    modifiedMs: null,
    readMs: null,
    ...row,
    folderId: directoryId,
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
  // A separate query, as SQLite would scan every row rather than search for either of two.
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

/**
 * Moves what is noted of `from`, and every folder inside it, to `to`, as it was renamed or moved.
 */
export function moveIndexed(db: CatalogDatabase, library: number, from: string, to: string): void {
  const { start, end } = pathRangeInside(from);
  const inLibrary = eq(indexedFolders.library, library);
  const moved = {
    directoryId: sql`${to} || substr(${indexedFolders.directoryId}, length(${from}) + 1)`,
  };
  db.update(indexedFolders)
    .set(moved)
    .where(matchAll(inLibrary, eq(indexedFolders.directoryId, from)))
    .run();
  db.update(indexedFolders)
    .set(moved)
    .where(
      matchAll(
        inLibrary,
        gte(indexedFolders.directoryId, start),
        lt(indexedFolders.directoryId, end),
      ),
    )
    .run();
}

/** Forgets which folders of `library` were read to the end. */
export function deleteIndexedFoldersOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(indexedFolders).where(eq(indexedFolders.library, library)).run();
}
