import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { entries, folders } from '#database/photo-index/schema';
import { wasReadToEnd } from '#repositories/indexed-folders';
import { KIND_CODES } from '#repositories/queries/codes';
import { atPlaceholderId, folderAt, parentPath } from '#repositories/queries/entry-ids';
import { isIn, parseNumbers } from '#repositories/queries/sql-helpers';
import { type FolderCover, joinEntryId, placeOf } from '@prism/shared';
import { sql } from 'drizzle-orm';

// A file's inode is its number on its disk, which a rename or move keeps.

/** A folder's tile as the catalog keeps it on the folder's row: its covers by entry number. */
export interface StoredSummary {
  hasEntries: boolean;
  hasSubfolders: boolean;
  covers: number[];
}

/** A folder's row, with its tile; `summary` is `null` until the writer works it out. */
export interface SummaryRow {
  id: string;
  parentId: string;
  summary: StoredSummary | null;
}

/** The tile columns as a query reads them. */
interface SummaryColumns {
  hasEntries: number | null;
  hasSubfolders: number | null;
  covers: string | null;
}

/** The tile a row's columns hold, or `null` if the writer has yet to work it out. */
export function storedSummary(row: SummaryColumns): StoredSummary | null {
  if (row.covers === null) {
    return null;
  }
  return {
    covers: parseNumbers(row.covers),
    hasEntries: row.hasEntries === 1,
    hasSubfolders: row.hasSubfolders === 1,
  };
}

const summaryAtQuery = preparedOnce((db) =>
  db
    .select({
      covers: entries.covers,
      hasEntries: entries.hasEntries,
      hasSubfolders: entries.hasSubfolders,
    })
    .from(entries)
    .where(atPlaceholderId)
    .prepare(),
);

/** The folder at `folderId` and its tile, if the catalog has it. */
export function summaryAt(
  db: CatalogDatabase,
  library: number,
  folderId: string,
): SummaryRow | undefined {
  const place = placeOf(folderId);
  const row = summaryAtQuery(db).get({ ...place, library });
  return row && { id: folderId, parentId: place.parentId, summary: storedSummary(row) };
}

const summaryDiffers = sql`NOT (
  ${entries.covers} IS ${sql.placeholder('covers')}
  AND ${entries.hasEntries} IS ${sql.placeholder('hasEntries')}
  AND ${entries.hasSubfolders} IS ${sql.placeholder('hasSubfolders')}
)`;

const storeQuery = preparedOnce((db) =>
  db
    .update(entries)
    .set({
      changeNumber: sql.placeholder('changeNumber'),
      covers: sql.placeholder('covers'),
      detailsOnly: 0,
      hasEntries: sql.placeholder('hasEntries'),
      hasSubfolders: sql.placeholder('hasSubfolders'),
    })
    .where(sql`${atPlaceholderId} AND ${summaryDiffers}`)
    .prepare(),
);

/** The tile columns that keep `summary`. */
export function summaryColumns(summary: StoredSummary) {
  return {
    covers: JSON.stringify(summary.covers),
    hasEntries: summary.hasEntries ? 1 : 0,
    hasSubfolders: summary.hasSubfolders ? 1 : 0,
  };
}

/** Keeps `summary` on the row of the folder at `folderId`, stamping `changeNumber` only if it differs. */
export function storeSummary(
  db: CatalogDatabase,
  library: number,
  folderId: string,
  summary: StoredSummary,
  changeNumber = 0,
): void {
  storeQuery(db).run({
    ...summaryColumns(summary),
    ...placeOf(folderId),
    changeNumber,
    library,
  });
}

/**
 * The covers of the first folder directly inside `folderId`, by name, with any, as stored; none
 * if no folder inside has stored any, a tile not yet worked out counting as none. Read through
 * `entries_folders_with_covers`, which holds only folders with covers, in order by name, so it
 * stops at the first. The partial index's condition is written as literals, as a bound parameter
 * would hide it from SQLite.
 */
export function firstSubfolderCovers(
  db: CatalogDatabase,
  library: number,
  folderId: string,
): number[] {
  const row = db.get<{ covers: string }>(
    sql`SELECT ${entries.covers} AS covers FROM ${entries} INDEXED BY entries_folders_with_covers
      WHERE ${entries.parent} = ${folderAt(library, folderId)}
        AND ${entries.kind} = ${sql.raw(String(KIND_CODES.directory))}
        AND ${entries.covers} IS NOT NULL AND ${entries.covers} <> '[]'
      ORDER BY ${entries.nameKey} LIMIT 1`,
  );
  return row ? parseNumbers(row.covers) : [];
}

/** A folder's tile as a row the window reads has it, and whether the folder was read. */
export interface FolderTileRow {
  id: string;
  summary: StoredSummary | null;
  read: boolean;
}

/** The tiles of the folders at `folderIds`, and whether each was read to the end. */
export function tilesAt(
  db: CatalogDatabase,
  library: number,
  folderIds: string[],
): FolderTileRow[] {
  return db
    .all<SummaryColumns & { id: string; read: number }>(
      sql`SELECT ${folders.path} AS id, ${entries.hasEntries} AS hasEntries,
        ${entries.hasSubfolders} AS hasSubfolders, ${entries.covers} AS covers,
        ${wasReadToEnd(library, folders.path)} AS read
        FROM ${folders} JOIN ${entries} ON ${entries.entry} = ${folders.entry}
        WHERE ${folders.library} = ${library} AND ${isIn(folders.path, folderIds)}`,
    )
    .map((row) => ({ id: row.id, read: row.read === 1, summary: storedSummary(row) }));
}

/**
 * The covers numbered `numbers`, by number, leaving out any that are gone. Only what finds a
 * cover's thumbnail is read: reading whole photos, with their details, made a page of folders
 * three times the size of a page of photos.
 */
export function coversByNumber(db: CatalogDatabase, numbers: number[]): Map<number, FolderCover> {
  const rows = db
    .select({
      adjustmentsHash: entries.adjustmentsHash,
      entry: entries.entry,
      inode: entries.inode,
      kind: entries.kind,
      modifiedMs: entries.modifiedMs,
      name: entries.name,
      parentId: parentPath,
      size: entries.size,
    })
    .from(entries)
    .where(isIn(entries.entry, numbers))
    .all();
  return new Map(
    rows.map((row) => {
      const metadata: FolderCover['metadata'] = {
        modifiedMs: row.modifiedMs ?? 0,
        size: row.size ?? 0,
      };
      if (row.inode !== null) {
        metadata.inode = row.inode;
      }
      const cover: FolderCover = {
        id: joinEntryId(row.parentId, row.name),
        kind: row.kind === KIND_CODES.video ? 'video' : 'image',
        metadata,
      };
      if (row.adjustmentsHash !== null) {
        cover.adjustmentsHash = row.adjustmentsHash;
      }
      return [row.entry, cover];
    }),
  );
}
