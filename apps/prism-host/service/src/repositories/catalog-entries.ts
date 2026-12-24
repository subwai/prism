import type { CatalogLookupConnection } from '#database/open';
import { STANDALONE_ROOT } from '@prism/catalog';

/** Catalog entry metadata resolved by its numeric host entry ID. */
export interface HostCatalogEntryRecord {
  /** Stable numeric entry ID assigned by the host catalog. */
  entry: number;
  /** Library-relative POSIX path (e.g. `2026/beach.jpg`). */
  id: string;
  /** File inode as recorded by the host indexer, or `null` if unknown. */
  inode: string | null;
  /** 0 folder, 1 photo, 2 video, 3 other file. */
  kind: number;
  /** Last modified timestamp (ms) recorded in the catalog, or `null`. */
  modifiedMs: number | null;
  /** File byte size recorded in the catalog, or `null`. */
  size: number | null;
}

/**
 * Looks up a single entry by its numeric `entry` primary key, joining `folders` by primary key so
 * the query resolves in two B-tree rowid lookups without touching the writer.
 */
export function findCatalogEntryByNumber(
  connection: CatalogLookupConnection,
  entryNumber: number,
): HostCatalogEntryRecord | null {
  const row = connection
    .prepare(
      `SELECT
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM entries e
       JOIN folders f ON f.folder = e.parent
       WHERE e.entry = ?`,
    )
    .get(entryNumber) as HostCatalogEntryRecord | undefined;
  return row ?? null;
}

/** Maximum bind parameters per batch query (well below SQLite's variable limit). */
const LOOKUP_BATCH_SIZE = 500;

/**
 * Resolves a bounded list of numeric entry IDs in batches by primary key, returning a map from
 * `entry` number to its metadata record.
 */
export function findCatalogEntriesByNumbers(
  connection: CatalogLookupConnection,
  entryNumbers: readonly number[],
): Map<number, HostCatalogEntryRecord> {
  const result = new Map<number, HostCatalogEntryRecord>();
  if (entryNumbers.length === 0) {
    return result;
  }

  const unique = [...new Set(entryNumbers)];
  for (let offset = 0; offset < unique.length; offset += LOOKUP_BATCH_SIZE) {
    const batch = unique.slice(offset, offset + LOOKUP_BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(', ');
    const rows = connection
      .prepare(
        `SELECT
           e.entry AS entry,
           CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
           e.inode AS inode,
           e.kind AS kind,
           e.modified_ms AS modifiedMs,
           e.size AS size
         FROM entries e
         JOIN folders f ON f.folder = e.parent
         WHERE e.entry IN (${placeholders})`,
      )
      .all(...batch) as unknown as HostCatalogEntryRecord[];
    for (const row of rows) {
      result.set(row.entry, row);
    }
  }
  return result;
}

/** The library's own number in a host catalog, which holds that one library at the root `/`. */
const HOST_LIBRARY = `(SELECT library FROM libraries WHERE root = '${STANDALONE_ROOT}')`;

/** Photos and videos in the order they last changed, and where the next page starts. */
export interface MediaEntriesPage {
  /** The last entry's change number and entry number; `null` if the page is empty. */
  end: { changeNumber: number; entry: number } | null;
  entries: HostCatalogEntryRecord[];
}

/**
 * Up to `limit` photos and videos that changed after `position`, least recently changed first,
 * through the `entries_change` index. A `null` position starts from the first.
 */
export function readMediaEntriesPage(
  connection: CatalogLookupConnection,
  { limit, position }: { limit: number; position: MediaEntriesPage['end'] },
): MediaEntriesPage {
  const rows = connection
    .prepare(
      `SELECT
         e.change_number AS changeNumber,
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM entries e INDEXED BY entries_change
       JOIN folders f ON f.folder = e.parent
       WHERE e.library = ${HOST_LIBRARY} AND e.kind IN (1, 2)
         AND (e.change_number, e.entry) > (?, ?)
       ORDER BY e.change_number, e.entry
       LIMIT ?`,
    )
    .all(
      position?.changeNumber ?? -1,
      position?.entry ?? -1,
      limit,
    ) as unknown as (HostCatalogEntryRecord & { changeNumber: number })[];
  const last = rows.at(-1);
  return {
    end: last ? { changeNumber: last.changeNumber, entry: last.entry } : null,
    entries: rows,
  };
}

/**
 * Up to `limit` of the catalog's files of exactly `sizeBytes`, after the entry numbered `after`,
 * in order of entry number, through the `entries_size` index. Paged, as a size that uncompressed
 * scans share can have thousands of files.
 */
export function findCatalogFilesOfSize(
  connection: CatalogLookupConnection,
  query: { after: number; limit: number; sizeBytes: number },
): HostCatalogEntryRecord[] {
  return connection
    .prepare(
      `SELECT
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM entries e INDEXED BY entries_size
       JOIN folders f ON f.folder = e.parent
       WHERE e.library = ${HOST_LIBRARY} AND e.size = ? AND e.kind <> 0 AND e.entry > ?
       ORDER BY e.entry
       LIMIT ?`,
    )
    .all(query.sizeBytes, query.after, query.limit) as unknown as HostCatalogEntryRecord[];
}

/** Up to `limit` entries numbered after `after`, in order of number, by the primary key. */
export function listCatalogEntriesAfter(
  connection: CatalogLookupConnection,
  query: { after: number; limit: number },
): HostCatalogEntryRecord[] {
  return connection
    .prepare(
      `SELECT
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM entries e
       CROSS JOIN folders f ON f.folder = e.parent
       WHERE e.entry > ?
       ORDER BY e.entry
       LIMIT ?`,
    )
    .all(query.after, query.limit) as unknown as HostCatalogEntryRecord[];
}

/**
 * The entry named `name` in the folder whose ID is `folderId` (`.` for the library's own), through
 * the `folders_path` and `entries_name` indexes, or `null` if the catalog holds none.
 */
export function findCatalogEntryInFolder(
  connection: CatalogLookupConnection,
  place: { folderId: string; name: string },
): HostCatalogEntryRecord | null {
  const row = connection
    .prepare(
      `SELECT
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM folders f INDEXED BY folders_path
       JOIN entries e INDEXED BY entries_name ON e.parent = f.folder AND e.name = ?
       WHERE f.library = ${HOST_LIBRARY} AND f.path = ?`,
    )
    .get(place.name, place.folderId) as HostCatalogEntryRecord | undefined;
  return row ?? null;
}

/**
 * The files and folders directly in the folder whose ID is `folderId` (`.` for the library's own),
 * through the `folders_path` and `entries_name` indexes.
 */
export function listCatalogEntriesInFolder(
  connection: CatalogLookupConnection,
  folderId: string,
): HostCatalogEntryRecord[] {
  return connection
    .prepare(
      `SELECT
         e.entry AS entry,
         CASE WHEN f.path = '.' THEN e.name ELSE f.path || '/' || e.name END AS id,
         e.inode AS inode,
         e.kind AS kind,
         e.modified_ms AS modifiedMs,
         e.size AS size
       FROM folders f INDEXED BY folders_path
       JOIN entries e INDEXED BY entries_name ON e.parent = f.folder
       WHERE f.library = ${HOST_LIBRARY} AND f.path = ?`,
    )
    .all(folderId) as unknown as HostCatalogEntryRecord[];
}

/**
 * How many entries the catalog holds inside the folder `folderId`, at any depth, counting at most
 * `limit`. Its folders are found through `folders_path`, as the paths inside `a/b` sort from
 * `a/b/` up to `a/b0`, and their entries through `entries_name`, so the count reads at most
 * `limit` entry rows however large the folder is.
 */
export function countCatalogEntriesInside(
  connection: CatalogLookupConnection,
  query: { folderId: string; limit: number },
): number {
  const { folderId, limit } = query;
  const row = connection
    .prepare(
      `SELECT count(*) AS count FROM (
         SELECT 1
         FROM folders f INDEXED BY folders_path
         JOIN entries e INDEXED BY entries_name ON e.parent = f.folder
         WHERE f.library = ${HOST_LIBRARY}
           AND (f.path = ? OR (f.path >= ? AND f.path < ?))
         LIMIT ?
       )`,
    )
    .get(folderId, `${folderId}/`, `${folderId}0`, limit) as { count: number } | undefined;
  return row?.count ?? 0;
}

/**
 * How many files, not folders, the catalog holds inside the folder `folderId`, at any depth,
 * through `folders_path` and `entries_name` as `countCatalogEntriesInside` does. It reads every
 * entry row inside, about 0.5 s for a folder of a million, so it is for a move or a Trash run of
 * the folder, once each.
 */
export function countCatalogFilesInside(
  connection: CatalogLookupConnection,
  folderId: string,
): number {
  const row = connection
    .prepare(
      `SELECT count(*) AS count
       FROM folders f INDEXED BY folders_path
       JOIN entries e INDEXED BY entries_name ON e.parent = f.folder
       WHERE f.library = ${HOST_LIBRARY}
         AND (f.path = ? OR (f.path >= ? AND f.path < ?))
         AND e.kind <> 0`,
    )
    .get(folderId, `${folderId}/`, `${folderId}0`) as { count: number } | undefined;
  return row?.count ?? 0;
}
