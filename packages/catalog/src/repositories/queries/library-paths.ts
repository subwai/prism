import { entryId, placeOf } from '#repositories/queries/entry-ids';
import { type SQL, sql } from 'drizzle-orm';

/**
 * Between the paths notes name entries by and where a host connection's catalog keeps them.
 *
 * A note names an entry by its path inside the library with `/` between names, whatever the
 * system (see `@prism/sync`'s `paths/`). A host's catalog keeps each folder's path joined with the
 * separator of the system the host runs on, `\` on Windows. The outbox keeps an entry's place as
 * the catalog does, its folder's path and its name, so every read finds it with the catalog's own
 * indexes, and this file is the one place that turns one into the other.
 */

/** The separator a host's catalog joins names with in its folders' paths. */
export type IdSeparator = '/' | '\\';

/** Where an entry is, as the catalog keeps it: the path of its folder, and its name. */
export interface Place {
  folderPath: string;
  name: string;
}

/** The place of the entry at `libraryPath`, as notes spell it, in a catalog using `separator`. */
export function placeOfLibraryPath(libraryPath: string, separator: IdSeparator): Place {
  const names = libraryPath.split('/');
  const name = names.pop() ?? libraryPath;
  return { folderPath: folderPathOf(names, separator), name };
}

/** The catalog's path of the folder at `libraryPath`, as notes spell it; `.` for the top. */
export function folderPathOfLibraryPath(libraryPath: string, separator: IdSeparator): string {
  return libraryPath === '.' ? '.' : folderPathOf(libraryPath.split('/'), separator);
}

function folderPathOf(names: string[], separator: IdSeparator) {
  return names.length === 0 ? '.' : names.join(separator);
}

/**
 * The IDs, as the window has them, of the folders the entry `id` is inside, nearest first, up to
 * the library's own folder, `.`.
 */
export function idsAbove(id: string, separator: IdSeparator): string[] {
  if (id === '.') {
    return [];
  }
  const { parentId } = placeOf(id);
  if (parentId === '.') {
    return ['.'];
  }
  const names = parentId.split(separator);
  const above = names.map((name, index) =>
    entryId(folderPathOf(names.slice(0, index), separator), name),
  );
  return [...above.toReversed(), '.'];
}

/** The catalog's path of the folder at `place`, worked out inside the SQL. */
export function folderPathIn(place: { folderPath: SQL; name: SQL }, separator: IdSeparator): SQL {
  return sql`iif(${place.folderPath} = '.', ${place.name},
    ${place.folderPath} || ${separator} || ${place.name})`;
}

/**
 * The paths of the folders inside the folder at `folderPath`, however deep, as a range of
 * `folders_path`: from its path and a separator up to its path and the character after it.
 */
export function pathRangeInsideIn(
  folderPath: SQL,
  separator: IdSeparator,
): { start: SQL; end: SQL } {
  const after = String.fromCodePoint((separator.codePointAt(0) ?? 0) + 1);
  return { end: sql`${folderPath} || ${after}`, start: sql`${folderPath} || ${separator}` };
}
