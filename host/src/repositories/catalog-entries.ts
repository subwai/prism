import type { CatalogLookupConnection } from '#database/open';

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
