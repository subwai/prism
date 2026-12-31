import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import { entries, folders, libraries } from '#database/photo-index/schema';
import type { NumberedCatalogEntry } from '#repositories/entries/entries';
import { KIND_CODES, kindOf, KINDS_WITH_DETAILS } from '#repositories/queries/codes';
import { folderAndInside, joinedIdIn } from '#repositories/queries/entry-ids';
import { isIn, selectionOf } from '#repositories/queries/sql-helpers';
import { LIBRARY_FOLDER_ID } from '@prism/shared';
import { eq, inArray, sql } from 'drizzle-orm';

/** The library's own number in a standalone catalog, which holds that one library at `/`. */
const standaloneLibrary = sql`(SELECT ${libraries.library} FROM ${libraries}
  WHERE ${libraries.root} = ${STANDALONE_ROOT})`;

/**
 * A file rather than a folder. Its value is a literal so SQLite can prove the condition implies
 * the partial index `entries_size`'s `WHERE kind <> 0`.
 */
const isFile = sql`${entries.kind} <> ${sql.raw(String(KIND_CODES.directory))}`;

const lookupColumns = {
  adjustmentsHash: entries.adjustmentsHash,
  entry: entries.entry,
  id: joinedIdIn(folders.path, entries.name),
  inode: entries.inode,
  kind: entries.kind,
  modifiedMs: entries.modifiedMs,
  size: entries.size,
};

const lookupSelection = selectionOf(lookupColumns);

interface LookupEntryRow {
  adjustmentsHash: string | null;
  entry: number;
  id: string;
  inode: string | null;
  kind: number;
  modifiedMs: number | null;
  size: number | null;
}

function numberedEntryOf(row: LookupEntryRow): NumberedCatalogEntry {
  const entry: NumberedCatalogEntry = {
    entry: row.entry,
    id: row.id,
    inode: row.inode,
    kind: kindOf(row.kind),
    modifiedMs: row.modifiedMs,
    size: row.size,
  };
  if (row.adjustmentsHash !== null) {
    entry.adjustmentsHash = row.adjustmentsHash;
  }
  return entry;
}

const entryByNumberQuery = preparedOnce((db) =>
  db
    .select(lookupColumns)
    .from(entries)
    .innerJoin(folders, eq(folders.folder, entries.parent))
    .where(eq(entries.entry, sql.placeholder('entry')))
    .prepare(),
);

/**
 * Looks up a single entry by its numeric `entry` primary key, joining `folders` by primary key so
 * the query resolves in two B-tree rowid lookups without touching the writer.
 */
export function findCatalogEntryByNumber(
  db: CatalogDatabase,
  entryNumber: number,
): NumberedCatalogEntry | null {
  const row = entryByNumberQuery(db).get({ entry: entryNumber });
  return row ? numberedEntryOf(row) : null;
}

/**
 * Resolves a list of numeric entry IDs by primary key in one query, returning a map from `entry`
 * number to its metadata record.
 */
export function findCatalogEntriesByNumbers(
  db: CatalogDatabase,
  entryNumbers: readonly number[],
): Map<number, NumberedCatalogEntry> {
  if (entryNumbers.length === 0) {
    return new Map();
  }
  const unique = [...new Set(entryNumbers)];
  const rows = db
    .select(lookupColumns)
    .from(entries)
    .innerJoin(folders, eq(folders.folder, entries.parent))
    .where(isIn(entries.entry, unique))
    .all();
  return new Map(rows.map((row) => [row.entry, numberedEntryOf(row)]));
}

/** Photos and videos in the order they last changed, and where the next page starts. */
export interface MediaEntriesPage {
  /** The last entry's change number and entry number; `null` if the page is empty. */
  end: { changeNumber: number; entry: number } | null;
  entries: NumberedCatalogEntry[];
}

/**
 * Up to `limit` photos and videos that changed after `position`, least recently changed first,
 * through the `entries_change` index. A `null` position starts from the first.
 */
export function readMediaEntriesPage(
  db: CatalogDatabase,
  { limit, position }: { limit: number; position: MediaEntriesPage['end'] },
): MediaEntriesPage {
  const rows = db.all<LookupEntryRow & { changeNumber: number }>(sql`
    SELECT ${entries.changeNumber} AS changeNumber, ${lookupSelection}
    FROM ${entries} INDEXED BY entries_change
    JOIN ${folders} ON ${folders.folder} = ${entries.parent}
    WHERE ${entries.library} = ${standaloneLibrary}
      AND ${inArray(entries.kind, KINDS_WITH_DETAILS)}
      AND (${entries.changeNumber}, ${entries.entry}) > (${position?.changeNumber ?? -1}, ${position?.entry ?? -1})
    ORDER BY ${entries.changeNumber}, ${entries.entry}
    LIMIT ${limit}`);
  const last = rows.at(-1);
  return {
    end: last ? { changeNumber: last.changeNumber, entry: last.entry } : null,
    entries: rows.map((row) => numberedEntryOf(row)),
  };
}

/**
 * Up to `limit` of the catalog's files of exactly `sizeBytes`, after the entry numbered `after`,
 * in order of entry number, through the `entries_size` index. Paged, as a size that uncompressed
 * scans share can have thousands of files.
 */
export function findCatalogFilesOfSize(
  db: CatalogDatabase,
  query: { after: number; limit: number; sizeBytes: number },
): NumberedCatalogEntry[] {
  return db
    .all<LookupEntryRow>(sql`
      SELECT ${lookupSelection}
      FROM ${entries} INDEXED BY entries_size
      JOIN ${folders} ON ${folders.folder} = ${entries.parent}
      WHERE ${entries.library} = ${standaloneLibrary}
        AND ${entries.size} = ${query.sizeBytes}
        AND ${isFile}
        AND ${entries.entry} > ${query.after}
      ORDER BY ${entries.entry}
      LIMIT ${query.limit}`)
    .map((row) => numberedEntryOf(row));
}

/** Up to `limit` entries numbered after `after`, in order of number, by the primary key. */
export function listCatalogEntriesAfter(
  db: CatalogDatabase,
  query: { after: number; limit: number },
): NumberedCatalogEntry[] {
  return db
    .all<LookupEntryRow>(sql`
      SELECT ${lookupSelection}
      FROM ${entries}
      CROSS JOIN ${folders} ON ${folders.folder} = ${entries.parent}
      WHERE ${entries.entry} > ${query.after}
      ORDER BY ${entries.entry}
      LIMIT ${query.limit}`)
    .map((row) => numberedEntryOf(row));
}

/**
 * The entry named `name` in the folder whose ID is `folderId` (`.` for the library's own), through
 * the `folders_path` and `entries_name` indexes, or `null` if the catalog holds none.
 */
export function findCatalogEntryInFolder(
  db: CatalogDatabase,
  place: { folderId: string; name: string },
): NumberedCatalogEntry | null {
  const row = db.get<LookupEntryRow>(sql`
    SELECT ${lookupSelection}
    FROM ${folders} INDEXED BY folders_path
    JOIN ${entries} INDEXED BY entries_name
      ON ${entries.parent} = ${folders.folder} AND ${entries.name} = ${place.name}
    WHERE ${folders.library} = ${standaloneLibrary} AND ${folders.path} = ${place.folderId}`);
  return row ? numberedEntryOf(row) : null;
}

/**
 * The files and folders directly in the folder whose ID is `folderId` (`.` for the library's own),
 * through the `folders_path` and `entries_name` indexes.
 */
export function listCatalogEntriesInFolder(
  db: CatalogDatabase,
  folderId: string,
): NumberedCatalogEntry[] {
  return db
    .all<LookupEntryRow>(sql`
      SELECT ${lookupSelection}
      FROM ${folders} INDEXED BY folders_path
      JOIN ${entries} INDEXED BY entries_name ON ${entries.parent} = ${folders.folder}
      WHERE ${folders.library} = ${standaloneLibrary} AND ${folders.path} = ${folderId}`)
    .map((row) => numberedEntryOf(row));
}

/**
 * How many files, not folders, the catalog holds inside `folderId`, at any depth. For `.`, counts
 * the whole library through the covering `entries_kind` index; for a subfolder, finds its folders
 * through `folders_path` and their files through `entries_name`.
 */
export function countCatalogFilesInside(db: CatalogDatabase, folderId: string): number {
  if (folderId === LIBRARY_FOLDER_ID) {
    const row = db.get<{ count: number }>(sql`
      SELECT count(*) AS count
      FROM ${entries} INDEXED BY entries_kind
      WHERE ${entries.library} = ${standaloneLibrary} AND ${entries.kind} <> ${KIND_CODES.directory}`);
    return row?.count ?? 0;
  }
  const row = db.get<{ count: number }>(sql`
    SELECT count(*) AS count
    FROM ${entries} INDEXED BY entries_name
    WHERE ${entries.parent} IN ${folderAndInside(standaloneLibrary, folderId)}
      AND ${entries.kind} <> ${KIND_CODES.directory}`);
  return row?.count ?? 0;
}
