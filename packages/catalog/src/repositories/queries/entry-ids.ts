import { entries, folders } from '#database/photo-index/schema';
import { matchAll } from '#repositories/queries/sql-helpers';
import { ID_SEPARATOR, placeOf } from '@prism/shared';
import {
  type Column,
  eq,
  gte,
  lt,
  type Placeholder,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';

/**
 * How the catalog finds an entry from its ID. An ID is a path inside the library's folder, with
 * `/` between names on every system (see `@prism/shared`'s `entry-ids.ts`), but the catalog keeps
 * an entry by its folder's number and its name, so these turn one into the other, inside the SQL
 * or before it runs.
 */

// The character after `/`, which ends the range of IDs inside a folder.
const AFTER_SEPARATOR = String.fromCodePoint((ID_SEPARATOR.codePointAt(0) ?? 0) + 1);

/**
 * The IDs inside `folderId`, as a range of the index rather than a scan of every row: from its
 * name and a `/` up to its name and the character after it. Every ID inside the folder sorts
 * in that range, as each starts with the folder's ID and a `/`.
 */
function pathRangeInside(folderId: string): { start: string; end: string } {
  return { end: `${folderId}${AFTER_SEPARATOR}`, start: `${folderId}${ID_SEPARATOR}` };
}

/**
 * Whether the ID in `column` is inside `folderId`, however deep, as a range the column's index can
 * search. Not for the library's own folder: the IDs at its top have no `./` before them.
 */
export function isInside(column: Column, folderId: string): SQL {
  const { start, end } = pathRangeInside(folderId);
  return matchAll(gte(column, start), lt(column, end));
}

/**
 * The paths of the folders inside the folder at `folderPath`, however deep, worked out inside the
 * SQL as `pathRangeInside` works them out before it runs.
 */
export function pathRangeInsideIn(folderPath: SQL): { start: SQL; end: SQL } {
  return {
    end: sql`${folderPath} || ${AFTER_SEPARATOR}`,
    start: sql`${folderPath} || ${ID_SEPARATOR}`,
  };
}

/** `joinEntryId` worked out inside the SQL: the ID of the entry `name` in the folder at `parentId`. */
export function joinedIdIn(parentId: SQLWrapper | string, name: SQLWrapper): SQL<string> {
  return sql<string>`iif(${parentId} = '.', ${name}, ${parentId} || ${ID_SEPARATOR} || ${name})`;
}

/** The ID of the entry in the folder at `parentId`, worked out inside the SQL. */
export function entryIdIn(parentId: SQLWrapper | string): SQL<string> {
  return joinedIdIn(parentId, entries.name);
}

/** The number of the folder at `folderId` in `library`, or `NULL` if the catalog has none. */
export function folderAt(library: number | Placeholder, folderId: string | Placeholder): SQL {
  return sql`(SELECT ${folders.folder} FROM ${folders}
    WHERE ${folders.library} = ${library} AND ${folders.path} = ${folderId})`;
}

/**
 * The numbers of the folder at `folderId` and every folder inside it, however deep: two
 * searches of `folders_path`, as SQLite would scan every folder rather than search for either.
 */
export function folderAndInside(library: number | SQL, folderId: string): SQL {
  return sql`(SELECT ${folders.folder} FROM ${folders}
      WHERE ${folders.library} = ${library} AND ${folders.path} = ${folderId}
    UNION ALL SELECT ${folders.folder} FROM ${folders}
      WHERE ${folders.library} = ${library} AND ${isInside(folders.path, folderId)})`;
}

/** The path of the folder an entry is in, which is its parent's ID. */
export const parentPath = sql<string>`(SELECT ${folders.path} FROM ${folders}
  WHERE ${folders.folder} = ${entries.parent})`;

/** The entry at `id` in `library`: its name in its folder, through `entries_name`. */
export function atId(library: number, id: string): SQL {
  const { parentId, name } = placeOf(id);
  return matchAll(eq(entries.parent, folderAt(library, parentId)), eq(entries.name, name));
}

/**
 * The entries at `ids` in `library`, through `entries_name`, however many there are. The `CROSS
 * JOIN` finds each one's folder by its path, where SQLite would read every folder of the
 * library for each.
 */
export function atIds(library: number, ids: readonly string[]): SQL {
  const places = JSON.stringify(
    ids.map((id) => {
      const { parentId, name } = placeOf(id);
      return [parentId, name];
    }),
  );
  return sql`(${entries.parent}, ${entries.name}) IN (
    SELECT ${folders.folder}, value ->> 1 FROM json_each(${places})
    CROSS JOIN ${folders} ON ${folders.library} = ${library} AND ${folders.path} = value ->> 0)`;
}

const placeholderFolder = folderAt(sql.placeholder('library'), sql.placeholder('parentId'));

/**
 * The entry named by the `name` placeholder in the folder at the `parentId` placeholder, in the
 * `library` placeholder's library; `placeOf` gives the two of an ID.
 */
export const atPlaceholderId = matchAll(
  eq(entries.parent, placeholderFolder),
  eq(entries.name, sql.placeholder('name')),
);
