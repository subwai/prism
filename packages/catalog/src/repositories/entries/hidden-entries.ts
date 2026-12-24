import type { CatalogDatabase } from '#database/catalog-database';
import { entries, folders } from '#database/photo-index/schema';
import { KIND_CODES } from '#repositories/queries/codes';
import { atIds, folderAt, isInside } from '#repositories/queries/entry-ids';
import { inScope, readFrom } from '#repositories/queries/scope';
import { isIn, matchAll, parseNumbers } from '#repositories/queries/sql-helpers';
import { joinEntryId } from '@prism/shared';
import { eq, notInArray, type SQL, sql } from 'drizzle-orm';

/**
 * The folder numbers at `directoryId` and every folder inside it, read through `folders_path`
 * and `folders_key`.
 */
function folderTreeNumbers(db: CatalogDatabase, library: number, directoryId: string): number[] {
  const row = db.get<{ folder: number; key: string }>(
    sql`SELECT ${folders.folder} AS folder, ${folders.key} AS key
      FROM ${folders} INDEXED BY folders_path
      WHERE ${folders.library} = ${library} AND ${folders.path} = ${directoryId}`,
  );
  if (!row) {
    return [];
  }
  return db
    .all<{ folder: number }>(
      sql`SELECT ${folders.folder} AS folder
        FROM ${folders} INDEXED BY folders_key
        WHERE ${folders.library} = ${library}
          AND ${folders.key} >= ${row.key} AND ${folders.key} < ${row.key} || char(2)
          AND (${folders.path} = ${directoryId} OR ${isInside(folders.path, directoryId)})`,
    )
    .map((found) => found.folder);
}

/**
 * Every entry number that belongs to any folder in `topLevelHidden`: the hidden folders' own
 * rows (through `entries_name`) plus every entry inside them (through `folders_path`,
 * `folders_key` and `entries_parent`). Only touches the hidden subtrees, never the rest of the
 * library.
 */
export function excludedEntryNumbers(
  db: CatalogDatabase,
  library: number,
  topLevelHidden: readonly string[],
): number[] {
  if (topLevelHidden.length === 0) {
    return [];
  }
  const folderEntryRows = db.all<{ entry: number }>(
    sql`SELECT ${entries.entry} AS entry
      FROM ${entries} INDEXED BY entries_name
      WHERE ${matchAll(atIds(library, [...topLevelHidden]), eq(entries.kind, KIND_CODES.directory))}`,
  );
  const folderNumbers: number[] = [];
  for (const directoryId of topLevelHidden) {
    folderNumbers.push(...folderTreeNumbers(db, library, directoryId));
  }
  const insideRows =
    folderNumbers.length > 0
      ? db.all<{ entry: number }>(
          sql`SELECT ${entries.entry} AS entry
            FROM ${entries} INDEXED BY entries_parent
            WHERE ${matchAll(eq(entries.library, library), isIn(entries.parent, folderNumbers))}`,
        )
      : [];
  const excluded = new Set<number>();
  for (const row of folderEntryRows) {
    excluded.add(row.entry);
  }
  for (const row of insideRows) {
    excluded.add(row.entry);
  }
  return [...excluded];
}

/**
 * Which of `folderIds` currently exist as folders in the catalog, read through `entries_name`.
 */
export function existingFoldersAt(
  db: CatalogDatabase,
  library: number,
  folderIds: readonly string[],
): string[] {
  if (folderIds.length === 0) {
    return [];
  }
  return db
    .all<{ parentId: string; name: string }>(
      sql`SELECT (SELECT f.path FROM ${folders} AS f WHERE f.folder = ${entries.parent}) AS parentId,
        ${entries.name} AS name
        FROM ${entries} INDEXED BY entries_name
        WHERE ${matchAll(atIds(library, [...folderIds]), eq(entries.kind, KIND_CODES.directory))}`,
    )
    .map((row) => joinEntryId(row.parentId, row.name));
}

/**
 * Whether `folderId` holds any visible entry or visible subfolder once `excludedNames` (direct
 * hidden child names) are left out, read through `entries_parent`.
 */
export function visibleContentsOf(
  db: CatalogDatabase,
  library: number,
  folderId: string,
  excludedNames: readonly string[],
): { hasEntries: boolean; hasSubfolders: boolean } {
  const scope = { directoryId: folderId, recursive: false };
  const conditions: SQL[] = [inScope(library, scope)];
  if (excludedNames.length > 0) {
    conditions.push(notInArray(entries.name, [...excludedNames]));
  }
  const first = db.get<{ kind: number }>(
    sql`SELECT ${entries.kind} AS kind FROM ${readFrom(scope)}
      WHERE ${matchAll(...conditions)}
      ORDER BY ${entries.grp} LIMIT 1`,
  );
  return { hasEntries: first !== undefined, hasSubfolders: first?.kind === KIND_CODES.directory };
}

/**
 * Up to `limit` direct subfolders of `folderId` that have stored covers, by name, excluding
 * `excludedNames`. Read through `entries_folders_with_covers` so it stops after checking at most
 * the few children that could themselves have hidden descendants plus one unaffected sibling.
 */
export function visibleSubfoldersWithCovers(
  db: CatalogDatabase,
  library: number,
  folderId: string,
  excludedNames: readonly string[],
  limit: number,
): { id: string; covers: number[] }[] {
  const conditions: SQL[] = [
    sql`${entries.parent} = ${folderAt(library, folderId)}`,
    sql`${entries.kind} = ${sql.raw(String(KIND_CODES.directory))}`,
    sql`${entries.covers} IS NOT NULL AND ${entries.covers} <> '[]'`,
  ];
  if (excludedNames.length > 0) {
    conditions.push(notInArray(entries.name, [...excludedNames]));
  }
  return db
    .all<{ name: string; covers: string }>(
      sql`SELECT ${entries.name} AS name, ${entries.covers} AS covers
        FROM ${entries} INDEXED BY entries_folders_with_covers
        WHERE ${matchAll(...conditions)}
        ORDER BY ${entries.nameKey} LIMIT ${limit}`,
    )
    .map((row) => ({ covers: parseNumbers(row.covers), id: joinEntryId(folderId, row.name) }));
}
