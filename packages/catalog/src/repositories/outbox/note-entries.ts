import type { CatalogDatabase } from '#database/catalog-database';
import { noteEntries, notes } from '#database/outbox/schema';
import { entries, folders } from '#database/photo-index/schema';
import { KIND_CODES } from '#repositories/queries/codes';
import {
  folderPathIn,
  type IdSeparator,
  pathRangeInsideIn,
  type Place,
} from '#repositories/queries/library-paths';
import { isPending } from '#repositories/queries/settled';
import { isIn, parseNumbers } from '#repositories/queries/sql-helpers';
import type { Rating } from '@prism/shared';
import { type SQL, sql } from 'drizzle-orm';

/** What one note does to one entry. */
type EntryEdit =
  | { kind: 'rating'; rating: Rating | null }
  | { kind: 'name'; newName: string }
  | { kind: 'trash' };

/** An entry a note changes, and how. */
export type NoteEntry = Place & EntryEdit;

/** A pending change of an entry, with the number of the note that makes it. */
export type PendingEntryEdit = NoteEntry & { sequence: number };

/**
 * A pending rating or rename of an entry the catalog holds, with what a view needs to show it:
 * the entry's number, and what places it in an order by name.
 */
export interface PendingCatalogEdit {
  entry: number;
  /** The entry's `grp` in the catalog: 0 for folders, which come first, and 1 for the rest. */
  grp: number;
  kind: number;
  /** The number and `key` of the folder it is in, which order a tree's entries. */
  folder: number;
  folderKey: string;
  /** For a rating: the new rating, or `null` to clear it. */
  rating: Rating | null;
  /** For a rename: the new name. */
  newName: string | null;
  sequence: number;
}

/** A row of `note_entries` as queries read it. */
interface NoteEntryRow {
  folderPath: string;
  name: string;
  kind: string;
  rating: Rating | null;
  newName: string | null;
  sequence: number;
}

function pendingEditOf(row: NoteEntryRow): PendingEntryEdit {
  const { folderPath, name, sequence } = row;
  switch (row.kind) {
    case 'rating': {
      return { folderPath, kind: 'rating', name, rating: row.rating, sequence };
    }
    case 'name': {
      return { folderPath, kind: 'name', name, newName: row.newName ?? name, sequence };
    }
    default: {
      return { folderPath, kind: 'trash', name, sequence };
    }
  }
}

const rowColumns = sql`${noteEntries.folderPath} AS folderPath, ${noteEntries.name} AS name,
  ${noteEntries.kind} AS kind, ${noteEntries.rating} AS rating,
  ${noteEntries.newName} AS newName, ${noteEntries.sequence} AS sequence`;

/** The note of each row, so only pending ones are read; see `isPending`. */
const ofPendingNote = sql`JOIN ${notes} ON ${notes.sequence} = ${noteEntries.sequence}
  AND ${isPending(notes)}`;

/**
 * Folders, as `entry_kind` codes them. Written into the SQL rather than passed, so SQLite sees
 * that the partial indexes of folders suit the query.
 */
const FOLDER = sql.raw(String(KIND_CODES.directory));

/** The catalog's folder of each row, and the entry the row changes in it. */
function inCatalog(library: number): SQL {
  return sql`CROSS JOIN ${folders} INDEXED BY folders_path
      ON ${folders.library} = ${library} AND ${folders.path} = ${noteEntries.folderPath}
    CROSS JOIN ${entries} INDEXED BY entries_name
      ON ${entries.parent} = ${folders.folder} AND ${entries.name} = ${noteEntries.name}`;
}

/**
 * Stores what the note numbered `sequence` changes, one row an entry, with the kind each entry has
 * in the catalog of `library`, found in the same statement. An entry listed twice keeps its last
 * change.
 */
export function insertNoteEntries(
  db: CatalogDatabase,
  { library, sequence, changes }: { library: number; sequence: number; changes: NoteEntry[] },
): void {
  const rows = JSON.stringify(
    changes.map((change) => [
      change.folderPath,
      change.name,
      change.kind,
      change.kind === 'rating' ? change.rating : null,
      change.kind === 'name' ? change.newName : null,
    ]),
  );
  db.run(sql`
    INSERT OR REPLACE INTO ${noteEntries}
      (sequence, folder_path, name, entry_kind, kind, rating, new_name)
    SELECT ${sequence}, value ->> 0, value ->> 1,
      (SELECT ${entries.kind} FROM ${folders} INDEXED BY folders_path
        CROSS JOIN ${entries} INDEXED BY entries_name
          ON ${entries.parent} = ${folders.folder} AND ${entries.name} = value ->> 1
        WHERE ${folders.library} = ${library} AND ${folders.path} = value ->> 0),
      value ->> 2, value ->> 3, value ->> 4
    FROM json_each(${rows})`);
}

/** The pending changes of the entries at `places`, in no order: one search of each place. */
export function pendingEditsAt(db: CatalogDatabase, places: Place[]): PendingEntryEdit[] {
  if (places.length === 0) {
    return [];
  }
  const asked = JSON.stringify(places.map(({ folderPath, name }) => [folderPath, name]));
  return db
    .all<NoteEntryRow>(sql`
      SELECT ${rowColumns} FROM json_each(${asked}) AS place
      CROSS JOIN ${noteEntries} INDEXED BY note_entries_place
        ON ${noteEntries.folderPath} = place.value ->> 0 AND ${noteEntries.name} = place.value ->> 1
      ${ofPendingNote}`)
    .map((row) => pendingEditOf(row));
}

/**
 * Every pending rating, or every pending rename, of an entry of `library`'s catalog, in no order:
 * a search of the catalog for each.
 */
export function pendingCatalogEdits(
  db: CatalogDatabase,
  library: number,
  kind: 'name' | 'rating',
): PendingCatalogEdit[] {
  return db.all<PendingCatalogEdit>(sql`
    SELECT ${entries.entry} AS entry, ${entries.grp} AS grp, ${entries.kind} AS kind,
      ${folders.folder} AS folder, ${folders.key} AS folderKey, ${noteEntries.rating} AS rating,
      ${noteEntries.newName} AS newName, ${noteEntries.sequence} AS sequence
    FROM ${noteEntries} INDEXED BY note_entries_kind
    ${ofPendingNote}
    ${inCatalog(library)}
    WHERE ${noteEntries.kind} = ${kind}`);
}

/**
 * The numbers of the entries of `library` that pending Trash notes take: those they name, and
 * everything inside the folders among them, however deep, in a catalog using `separator`.
 */
export function pendingTrashedEntries(
  db: CatalogDatabase,
  { library, separator }: { library: number; separator: IdSeparator },
): number[] {
  const trashedFolders = sql`${noteEntries.kind} = 'trash' AND ${noteEntries.entryKind} = ${FOLDER}`;
  const trashedFolder = folderPathIn(
    { folderPath: sql`${noteEntries.folderPath}`, name: sql`${noteEntries.name}` },
    separator,
  );
  const inside = pathRangeInsideIn(trashedFolder, separator);
  const insideFolders = (folderMatch: SQL) => sql`
    SELECT inside.entry FROM ${noteEntries} INDEXED BY note_entries_trashed_folders
    ${ofPendingNote}
    CROSS JOIN ${folders} INDEXED BY folders_path
      ON ${folders.library} = ${library} AND ${folderMatch}
    CROSS JOIN ${entries} AS inside INDEXED BY entries_parent ON inside.parent = ${folders.folder}
    WHERE ${trashedFolders}`;
  const row = db.get<{ entries: string }>(sql`
    SELECT json_group_array(entry) AS entries FROM (
      SELECT ${entries.entry} AS entry FROM ${noteEntries} INDEXED BY note_entries_kind
      ${ofPendingNote}
      ${inCatalog(library)}
      WHERE ${noteEntries.kind} = 'trash'
      UNION ALL ${insideFolders(sql`${folders.path} = ${trashedFolder}`)}
      UNION ALL ${insideFolders(sql`${folders.path} >= ${inside.start} AND ${folders.path} < ${inside.end}`)}
    )`);
  return parseNumbers(row?.entries);
}

/** The folders that pending notes rename or move to the Trash, for the tree, in no order. */
export function pendingFolderEdits(db: CatalogDatabase): PendingEntryEdit[] {
  return db
    .all<NoteEntryRow>(sql`
      SELECT ${rowColumns} FROM ${noteEntries} INDEXED BY note_entries_renamed_folders
      ${ofPendingNote}
      WHERE ${noteEntries.kind} = 'name' AND ${noteEntries.entryKind} = ${FOLDER}
      UNION ALL
      SELECT ${rowColumns} FROM ${noteEntries} INDEXED BY note_entries_trashed_folders
      ${ofPendingNote}
      WHERE ${noteEntries.kind} = 'trash' AND ${noteEntries.entryKind} = ${FOLDER}`)
    .map((row) => pendingEditOf(row));
}

/** The folders holding the folders the note numbered `sequence` changes, each once. */
export function foldersHoldingChangedFolders(db: CatalogDatabase, sequence: number): string[] {
  return db
    .all<{ folderPath: string }>(sql`
      SELECT DISTINCT ${noteEntries.folderPath} AS folderPath
      FROM ${noteEntries} INDEXED BY sqlite_autoindex_note_entries_1
      WHERE ${noteEntries.sequence} = ${sequence} AND ${noteEntries.entryKind} = ${FOLDER}`)
    .map((row) => row.folderPath);
}

/** Removes what the notes numbered `sequences` change. */
export function deleteNoteEntries(db: CatalogDatabase, sequences: number[]): void {
  db.delete(noteEntries).where(isIn(noteEntries.sequence, sequences)).run();
}
