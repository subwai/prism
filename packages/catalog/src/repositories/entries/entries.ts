import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { KIND_CODES, kindOf, nameFold, nameKey } from '#repositories/queries/codes';
import {
  atId,
  atIds,
  atPlaceholderId,
  folderAndInside,
  parentPath,
} from '#repositories/queries/entry-ids';
import { inScope, readFrom, type Scope } from '#repositories/queries/scope';
import { isIn, matchAll, selectionOf } from '#repositories/queries/sql-helpers';
import { joinEntryId, type PhotoEntry, placeOf } from '@prism/shared';
import { count, eq, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.
// A file's inode is its number on its disk, which a rename or move keeps.

/**
 * What the catalog knows of an entry, to tell whether a new read of its folder finds it different.
 */
export interface CatalogEntry {
  id: string;
  kind: PhotoEntry['kind'];
  size: number | null;
  modifiedMs: number | null;
  /** The file's inode, `'0'` where the disk reports none; `null` if no read has kept it yet. */
  inode: string | null;
  /** Short SHA-256 hex digest of active Lightroom visual adjustments; omitted when unedited. */
  adjustmentsHash?: string | null;
}

/** A `CatalogEntry` paired with its host/catalog numeric entry ID. */
export interface NumberedCatalogEntry extends CatalogEntry {
  entry: number;
}

type EntryRow = typeof entries.$inferSelect;

const knownColumns = {
  adjustmentsHash: entries.adjustmentsHash,
  inode: entries.inode,
  kind: entries.kind,
  modifiedMs: entries.modifiedMs,
  name: entries.name,
  parentId: parentPath,
  size: entries.size,
};

const knownSelection = selectionOf(knownColumns);

function catalogEntryOf({
  adjustmentsHash,
  parentId,
  name,
  kind,
  ...row
}: Pick<EntryRow, 'adjustmentsHash' | 'inode' | 'kind' | 'modifiedMs' | 'name' | 'size'> & {
  parentId: string;
}): CatalogEntry {
  return adjustmentsHash === null
    ? { ...row, id: joinEntryId(parentId, name), kind: kindOf(kind) }
    : { ...row, adjustmentsHash, id: joinEntryId(parentId, name), kind: kindOf(kind) };
}

/**
 * Removes the entry at `id`, and everything inside it if it is a folder. Returns whether it was a
 * folder.
 */
export function removeEntry(db: CatalogDatabase, library: number, id: string): boolean {
  const [removed] = db
    .delete(entries)
    .where(atId(library, id))
    .returning({ kind: entries.kind })
    .all();
  // A separate query, as SQLite would scan every row rather than search for either of two.
  db.delete(entries)
    .where(sql`${entries.parent} IN ${folderAndInside(library, id)}`)
    .run();
  return removed?.kind === KIND_CODES.directory;
}

/** Target destination for moving an entry inside `moveEntry`. */
export interface MoveEntryTarget {
  from: string;
  parent: number;
  name: string;
  changeNumber?: number;
}

/**
 * Moves the entry at `from` into the folder numbered `parent` as `name`, as it was renamed or
 * moved. Its row keeps its number, so its details, tags and covers stay with it. Returns its
 * number and kind, or `undefined` if the catalog has no entry at `from`.
 */
export function moveEntry(
  db: CatalogDatabase,
  library: number,
  { changeNumber = 0, from, name, parent }: MoveEntryTarget,
): { entry: number; kind: number } | undefined {
  const [moved] = db
    .update(entries)
    .set({
      changeNumber,
      detailsOnly: 0,
      name,
      nameFold: nameFold(name),
      nameKey: nameKey(name),
      parent,
    })
    .where(atId(library, from))
    .returning({ entry: entries.entry, kind: entries.kind })
    .all();
  return moved;
}

const entryNumberQuery = preparedOnce((db) =>
  db.select({ entry: entries.entry }).from(entries).where(atPlaceholderId).prepare(),
);

/** The number of the entry at `id`, if the catalog has it. */
export function entryNumberOf(
  db: CatalogDatabase,
  library: number,
  id: string,
): number | undefined {
  return entryNumberQuery(db).get({ ...placeOf(id), library })?.entry;
}

/**
 * What the catalog holds directly inside `directoryId`, through the index `readFrom` names:
 * left to choose, SQLite reads the whole library through `entries_kind` to find the folder's.
 */
export function catalogEntriesIn(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): CatalogEntry[] {
  const scope = { directoryId, recursive: false };
  return db
    .all<Parameters<typeof catalogEntryOf>[0]>(
      sql`SELECT ${knownSelection} FROM ${readFrom(scope)} WHERE ${inScope(library, scope)}`,
    )
    .map((row) => catalogEntryOf(row));
}

/** `catalogEntriesIn`, with each entry's number, which a host's URL for its original needs. */
export function numberedEntriesIn(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): NumberedCatalogEntry[] {
  const scope = { directoryId, recursive: false };
  return db
    .all<Parameters<typeof catalogEntryOf>[0] & { entry: number }>(
      sql`SELECT ${knownSelection}, ${entries.entry} AS entry
        FROM ${readFrom(scope)} WHERE ${inScope(library, scope)}`,
    )
    .map(({ entry, ...row }) => Object.assign(catalogEntryOf(row), { entry }));
}

/** What the catalog knows of the entries at `ids`, leaving out those it has none of. */
export function catalogEntriesAt(
  db: CatalogDatabase,
  library: number,
  ids: string[],
): CatalogEntry[] {
  return db
    .select(knownColumns)
    .from(entries)
    .where(atIds(library, ids))
    .all()
    .map((row) => catalogEntryOf(row));
}

/** What the catalog knows of the entries at `ids`, including their numeric entry IDs. */
export function numberedEntriesAt(
  db: CatalogDatabase,
  library: number,
  ids: string[],
): NumberedCatalogEntry[] {
  if (ids.length === 0) {
    return [];
  }
  return db
    .select({ ...knownColumns, entry: entries.entry })
    .from(entries)
    .where(atIds(library, ids))
    .all()
    .map(({ entry, ...row }) => Object.assign(catalogEntryOf(row), { entry }));
}

/** What the catalog knows of the entries numbered `numbers`, by number, leaving out any gone. */
export function catalogEntriesByNumber(
  db: CatalogDatabase,
  numbers: number[],
): Map<number, CatalogEntry> {
  const rows = db
    .select({ ...knownColumns, entry: entries.entry })
    .from(entries)
    .where(isIn(entries.entry, numbers))
    .all();
  return new Map(rows.map(({ entry, ...row }) => [entry, catalogEntryOf(row)]));
}

/** An entry the catalog has, by its ID and its number. */
export interface NumberedEntry {
  id: string;
  entry: number;
  kind: PhotoEntry['kind'];
}

/**
 * The entries of `scope` at `ids`, leaving out those it has none of: each found by its ID
 * through `entries_name`, where SQLite would read the whole library through `entries_kind`.
 */
export function findInScope(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  ids: string[],
): NumberedEntry[] {
  return db
    .all<{ entry: number; kind: number; name: string; parentId: string }>(
      sql`SELECT ${entries.entry} AS entry, ${entries.kind} AS kind, ${entries.name} AS name,
        ${parentPath} AS parentId FROM ${entries} INDEXED BY entries_name
        WHERE ${matchAll(inScope(library, scope), atIds(library, ids))}`,
    )
    .map((row) => ({
      entry: row.entry,
      id: joinEntryId(row.parentId, row.name),
      kind: kindOf(row.kind),
    }));
}

/** An entry inside a folder, as a plan to move entries to the Trash reads it. */
export interface TreeEntry {
  entry: number;
  id: string;
  parentId: string;
  name: string;
  kind: PhotoEntry['kind'];
  size: number | null;
  modifiedMs: number | null;
  /** A photo's rating from its file; the ratings file keeps the rest. */
  rating: number | null;
  camera: string | null;
  lens: string | null;
  /** What a site counted of a photo or video, as its file says. */
  likeCount: number | null;
  viewCount: number | null;
  approvalPercent: number | null;
}

/**
 * Everything inside `directoryId`, however deep: folders first, then by name.
 * Tags are omitted here so planning does not run a correlated `entry_tags` subquery on every row
 * of a 2M-entry library; callers batch-load tags only for entries shown in the plan.
 */
export function treeInside(db: CatalogDatabase, library: number, directoryId: string): TreeEntry[] {
  const scope = { directoryId, recursive: true };
  return db
    .all<Omit<TreeEntry, 'id' | 'kind'> & { kind: number }>(
      sql`
      SELECT ${entries.entry} AS entry, ${parentPath} AS parentId, ${entries.name} AS name, ${entries.kind} AS kind, ${entries.size} AS size,
        ${entries.modifiedMs} AS modifiedMs, ${entries.rating} AS rating,
        ${entries.camera} AS camera, ${entries.lens} AS lens,
        ${entries.likeCount} AS likeCount, ${entries.viewCount} AS viewCount,
        ${entries.approvalPercent} AS approvalPercent
      FROM ${readFrom(scope)} WHERE ${inScope(library, scope)}
      ORDER BY ${entries.grp}, ${entries.nameKey}, ${entries.entry}`,
    )
    .map((row) =>
      Object.assign(row, {
        id: joinEntryId(row.parentId, row.name),
        kind: kindOf(row.kind),
      }),
    );
}

/** How many entries the catalog holds of `library`. */
export function countEntries(db: CatalogDatabase, library: number): number {
  const [row] = db
    .select({ count: count() })
    .from(entries)
    .where(eq(entries.library, library))
    .all();
  return row?.count ?? 0;
}

/** Deletes every entry of `library`. */
export function deleteEntriesOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(entries).where(eq(entries.library, library)).run();
}

/** The largest entry number there has been, to size sets of them. */
export function largestEntryNumber(db: CatalogDatabase): number {
  const row = db.get<{ seq: number }>(sql`SELECT seq FROM sqlite_sequence WHERE name = 'entries'`);
  return row?.seq ?? 0;
}
