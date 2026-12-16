import type { CatalogDatabase } from '#database/catalog-database';
import { adds } from '#database/outbox/schema';
import { entries, folders } from '#database/photo-index/schema';
import type { HostChange } from '#repositories/outbox/notes';
import { pathRangeInside } from '#repositories/queries/entry-ids';
import { isWholeLibrary, type Scope } from '#repositories/queries/scope';
import { isPending, isSettled } from '#repositories/queries/settled';
import { isIn } from '#repositories/queries/sql-helpers';
import { type SQL, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/** A file added on this Mac, as it waits to be filed; see `adds`. */
export interface NewAdd {
  opId: string;
  folderPath: string;
  name: string;
  /** Its kind code; see `KIND_CODES`. */
  kind: number;
  size: number;
  modifiedMs: number;
  contentHash: string;
  localPath: string;
}

/** A pending add as reads show it, with what places it in a view's order. */
export interface PendingAdd {
  /** The add's own number; views hold it as the entry number `-add`. */
  add: number;
  folderPath: string;
  name: string;
  kind: number;
  size: number;
  modifiedMs: number;
  /** The number and `key` of the catalog's folder it goes into; `null` if there is none yet. */
  folder: number | null;
  folderKey: string | null;
}

/** An add the catalog holds now, with where its file waits on this Mac. */
export interface SettledAdd {
  opId: string;
  localPath: string;
  /** The folder it went into and its name, as added; the host may have filed it under another. */
  folderPath: string;
  name: string;
  size: number;
}

const pendingColumns = sql`${adds.add} AS "add", ${adds.folderPath} AS folderPath,
  ${adds.name} AS name, ${adds.kind} AS kind, ${adds.size} AS size,
  ${adds.modifiedMs} AS modifiedMs, ${folders.folder} AS folder, ${folders.key} AS folderKey`;

/** The catalog's folder each add goes into, if it has one. */
function withFolder(library: number): SQL {
  return sql`LEFT JOIN ${folders} INDEXED BY folders_path
    ON ${folders.library} = ${library} AND ${folders.path} = ${adds.folderPath}`;
}

/**
 * Whether a pending add still shows: the primary hasn't confirmed it, or this catalog hasn't
 * caught up to the change it named (see `isPending`), and the catalog doesn't list the filed file
 * yet. Catch-up can bring the host's row before the host's answer, so the add and the file
 * would show as two tiles for a moment. The file is the entry with the add's folder, name and
 * size; one with another size is a different file that had the name already, and the host files
 * the add beside it under a free name. Reads the add's folder from `withFolder`.
 */
function stillShows(): SQL {
  return sql`${isPending(adds)} AND NOT EXISTS (
    SELECT 1 FROM ${entries} INDEXED BY entries_name
    WHERE ${entries.parent} = ${folders.folder} AND ${entries.name} = ${adds.name}
      AND ${entries.size} = ${adds.size})`;
}

/** Stores a file added on this Mac; returns its number. */
export function insertAdd(db: CatalogDatabase, add: NewAdd): number {
  const row = db.insert(adds).values(add).returning({ add: adds.add }).get();
  return row.add;
}

/** The pending adds that go into `scope`'s folders, in no order. */
export function pendingAddsIn(db: CatalogDatabase, library: number, scope: Scope): PendingAdd[] {
  const read = (where: SQL) =>
    db.all<PendingAdd>(sql`
      SELECT ${pendingColumns} FROM ${adds} INDEXED BY adds_place ${withFolder(library)}
      WHERE ${where} AND ${stillShows()}`);
  if (isWholeLibrary(scope)) {
    return read(sql`1`);
  }
  const into = read(sql`${adds.folderPath} = ${scope.directoryId}`);
  if (!scope.recursive) {
    return into;
  }
  const { start, end } = pathRangeInside(scope.directoryId);
  return [...into, ...read(sql`${adds.folderPath} >= ${start} AND ${adds.folderPath} < ${end}`)];
}

/** The pending adds numbered `numbers`, in no order. */
export function pendingAddsByNumber(
  db: CatalogDatabase,
  library: number,
  numbers: number[],
): PendingAdd[] {
  if (numbers.length === 0) {
    return [];
  }
  return db.all<PendingAdd>(sql`
    SELECT ${pendingColumns} FROM ${adds} ${withFolder(library)}
    WHERE ${isIn(adds.add, numbers)} AND ${stillShows()}`);
}

/** The pending add named `name` in the folder at `folderPath`, if one waits there. */
export function pendingAddAt(
  db: CatalogDatabase,
  library: number,
  { folderPath, name }: { folderPath: string; name: string },
): PendingAdd | null {
  return (
    db.get<PendingAdd>(sql`
      SELECT ${pendingColumns} FROM ${adds} INDEXED BY adds_place ${withFolder(library)}
      WHERE ${adds.folderPath} = ${folderPath} AND ${adds.name} = ${name} AND ${stillShows()}
      ORDER BY ${adds.add} DESC LIMIT 1`) ?? null
  );
}

/** Marks the adds of the notes `opIds` as filed, held by the host's catalog at `change`. */
export function confirmAdds(db: CatalogDatabase, opIds: string[], change: HostChange): void {
  db.update(adds)
    .set({ confirmedChangeNumber: change.changeNumber, confirmedEpoch: change.epoch })
    .where(isIn(adds.opId, opIds))
    .run();
}

/** The adds this catalog holds now, in no order. */
export function settledAdds(db: CatalogDatabase): (SettledAdd & { add: number })[] {
  return db.all<SettledAdd & { add: number }>(sql`
    SELECT ${adds.add} AS "add", ${adds.opId} AS opId, ${adds.localPath} AS localPath,
      ${adds.folderPath} AS folderPath, ${adds.name} AS name, ${adds.size} AS size
    FROM ${adds} INDEXED BY adds_confirmed WHERE ${isSettled(adds)}`);
}

/** Removes the adds numbered `numbers`. */
export function deleteAdds(db: CatalogDatabase, numbers: number[]): void {
  db.delete(adds).where(isIn(adds.add, numbers)).run();
}

/** An add still to upload and file, with where its file waits on this Mac. */
export interface UnfiledAdd {
  opId: string;
  contentHash: string;
  size: number;
  localPath: string;
}

/** Up to `limit` adds the primary has not filed yet, in the order they were added. */
export function unfiledAdds(db: CatalogDatabase, limit: number): UnfiledAdd[] {
  return db.all<UnfiledAdd>(sql`
    SELECT ${adds.opId} AS opId, ${adds.contentHash} AS contentHash, ${adds.size} AS size,
      ${adds.localPath} AS localPath
    FROM ${adds} INDEXED BY adds_unconfirmed
    WHERE ${adds.confirmedChangeNumber} IS NULL
    ORDER BY ${adds.add} LIMIT ${limit}`);
}

/** How many adds the primary has not filed yet, and their bytes. */
export function countUnfiledAdds(db: CatalogDatabase): { count: number; bytes: number } {
  const row = db.get<{ count: number; bytes: number | null }>(sql`
    SELECT count(*) AS count, sum(${adds.size}) AS bytes FROM ${adds} INDEXED BY adds_unconfirmed
    WHERE ${adds.confirmedChangeNumber} IS NULL`);
  return { bytes: row?.bytes ?? 0, count: row?.count ?? 0 };
}

/** Removes the add of the note `opId`; returns where its file waits, or `null` if none. */
export function deleteAddOf(db: CatalogDatabase, opId: string): string | null {
  const row = db
    .delete(adds)
    .where(isIn(adds.opId, [opId]))
    .returning({ localPath: adds.localPath })
    .get();
  return row?.localPath ?? null;
}
