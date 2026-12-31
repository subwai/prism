import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import { entries, entryAdjustments, folders, libraries } from '#database/photo-index/schema';
import type { NumberedCatalogEntry } from '#repositories/entries/entries';
import { KIND_CODES, kindOf, KINDS_WITH_DETAILS } from '#repositories/queries/codes';
import { folderAndInside, joinedIdIn } from '#repositories/queries/entry-ids';
import { isIn, selectionOf } from '#repositories/queries/sql-helpers';
import { LIBRARY_FOLDER_ID } from '@prism/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import path from 'node:path';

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

/** A photo's `.xmp` sidecar as the catalog last saw it. The catalog has no entry for it. */
export interface CatalogSidecar {
  name: string;
  modifiedMs: number;
  size: number;
}

/** An entry with the sidecar beside it, for what goes through every file of the library. */
export interface EntryWithSidecar extends NumberedCatalogEntry {
  sidecar: CatalogSidecar | null;
}

interface EntryWithSidecarRow extends LookupEntryRow {
  sidecarModifiedMs: number | null;
  sidecarName: string | null;
  sidecarSize: number | null;
}

const lookupWithSidecarSelection = selectionOf({
  ...lookupColumns,
  sidecarModifiedMs: entryAdjustments.sidecarModifiedMs,
  sidecarName: entryAdjustments.sidecarName,
  sidecarSize: entryAdjustments.sidecarSize,
});

/** The entry's row in `entry_adjustments`, found by its number, if it has one. */
const joinSidecar = sql`LEFT JOIN ${entryAdjustments}
  ON ${entryAdjustments.entry} = ${entries.entry} AND ${entryAdjustments.source} = 'sidecar'`;

function entryWithSidecarOf(row: EntryWithSidecarRow): EntryWithSidecar {
  const { sidecarModifiedMs: modifiedMs, sidecarName: name, sidecarSize: size } = row;
  const sidecar =
    name === null || modifiedMs === null || size === null ? null : { modifiedMs, name, size };
  return { ...numberedEntryOf(row), sidecar };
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

/**
 * Up to `limit` entries numbered after `after`, each with its sidecar, in order of number, by the
 * primary key.
 */
export function listCatalogEntriesAfter(
  db: CatalogDatabase,
  query: { after: number; limit: number },
): EntryWithSidecar[] {
  return db
    .all<EntryWithSidecarRow>(sql`
      SELECT ${lookupWithSidecarSelection}
      FROM ${entries}
      CROSS JOIN ${folders} ON ${folders.folder} = ${entries.parent}
      ${joinSidecar}
      WHERE ${entries.entry} > ${query.after}
      ORDER BY ${entries.entry}
      LIMIT ${query.limit}`)
    .map((row) => entryWithSidecarOf(row));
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
 * The `.xmp` file `sidecarName` in the folder `folderId`, or `null` if the catalog has it paired with
 * no photo. Its photo's name starts as its own does, so the `entries_name` index finds the few names
 * it can be. A photo whose name differs in case from its sidecar's isn't found.
 */
export function findCatalogSidecarInFolder(
  db: CatalogDatabase,
  place: { folderId: string; sidecarName: string },
): CatalogSidecar | null {
  // `a.xmp` is for `a.CR3`, and `a.CR3.xmp` too. Both sort from `a` up to `a/`, as `/` is the
  // character after `.`.
  const start = path.parse(place.sidecarName).name;
  const row = db.get<CatalogSidecar>(sql`
    SELECT ${entryAdjustments.sidecarName} AS name, ${entryAdjustments.sidecarSize} AS size,
      ${entryAdjustments.sidecarModifiedMs} AS modifiedMs
    FROM ${folders} INDEXED BY folders_path
    JOIN ${entries} INDEXED BY entries_name ON ${entries.parent} = ${folders.folder}
      AND ${entries.name} >= ${start} AND ${entries.name} < ${`${start}/`}
    JOIN ${entryAdjustments} ON ${entryAdjustments.entry} = ${entries.entry}
    WHERE ${folders.library} = ${standaloneLibrary} AND ${folders.path} = ${place.folderId}
      AND ${entryAdjustments.source} = 'sidecar'
      AND ${entryAdjustments.sidecarName} = ${place.sidecarName}`);
  return row ?? null;
}

/**
 * The files and folders directly in the folder whose ID is `folderId` (`.` for the library's own),
 * each with its sidecar, through the `folders_path` and `entries_name` indexes.
 */
export function listCatalogEntriesInFolder(
  db: CatalogDatabase,
  folderId: string,
): EntryWithSidecar[] {
  return db
    .all<EntryWithSidecarRow>(sql`
      SELECT ${lookupWithSidecarSelection}
      FROM ${folders} INDEXED BY folders_path
      JOIN ${entries} INDEXED BY entries_name ON ${entries.parent} = ${folders.folder}
      ${joinSidecar}
      WHERE ${folders.library} = ${standaloneLibrary} AND ${folders.path} = ${folderId}`)
    .map((row) => entryWithSidecarOf(row));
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
