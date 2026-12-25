import type { CatalogDatabase } from '#database/catalog-database';
import { entries, folders } from '#database/photo-index/schema';
import { isInside } from '#repositories/queries/entry-ids';
import {
  inScope,
  isWholeLibrary,
  type LibraryIndex,
  readFrom,
  type Scope,
} from '#repositories/queries/scope';
import { parseNumbers } from '#repositories/queries/sql-helpers';
import type { SiteCount, SortOrder } from '@prism/shared';
import { type SQL, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/** A scope's entries in order, and the kind of each as the catalog codes it. */
export interface ScopeOrder {
  entries: Int32Array;
  kinds: Uint8Array;
  /**
   * How many entries at the end of the order lack what it sorts by, such as a site's count of
   * likes. They stay last whichever the direction, so a descending view leaves them be.
   */
  withoutValue: number;
}

/** The sorts that read the scope's entries in one query; see `site-count-orders.ts` for the rest. */
export type ScopeSort = Exclude<SortOrder, SiteCount>;

/**
 * The order each sort reads entries in: folders first, then by the sort, then by name, then by
 * entry number. The sort by name of a folder's tree goes by folder first; see `byName`.
 */
const ORDER_BY: Record<ScopeSort, SQL> = {
  created: sql`${entries.grp}, ${entries.createdMs}, ${entries.nameKey}, ${entries.entry}`,
  modified: sql`${entries.grp}, ${entries.modifiedMs}, ${entries.nameKey}, ${entries.entry}`,
  name: sql`${entries.grp}, ${entries.nameKey}, ${entries.entry}`,
  size: sql`${entries.grp}, ${entries.size}, ${entries.nameKey}, ${entries.entry}`,
  taken: sql`${entries.grp}, coalesce(${entries.takenMs}, ${entries.modifiedMs}), ${entries.nameKey}, ${entries.entry}`,
};

/** The sorts a whole library reads straight from an index; the others sort what they read. */
const SORT_INDEXES: Partial<Record<ScopeSort, LibraryIndex>> = {
  taken: 'entries_taken',
};

/** A query's entries and their kinds, as SQLite gathers them, in the order it reads them. */
function gathered(db: CatalogDatabase, query: SQL) {
  const row = db.get<{ entries: string; kinds: string }>(sql`
    SELECT json_group_array(entry) AS entries, json_group_array(kind) AS kinds FROM (${query})`);
  return { entries: parseNumbers(row?.entries), kinds: parseNumbers(row?.kinds) };
}

/** The folders of `scope`, which must be recursive: every one of the library, or of a tree. */
function foldersOf(library: number, { directoryId }: Scope): SQL {
  if (directoryId === '.') {
    return sql`${folders.library} = ${library}`;
  }
  // The tree's keys follow its folder's, which leaves out its siblings, and its paths follow
  // its folder's path, which leaves out folders elsewhere whose names fold alike.
  const key = sql`(SELECT tree.key FROM ${folders} AS tree
    WHERE tree.library = ${library} AND tree.path = ${directoryId})`;
  return sql`${folders.library} = ${library}
    AND ${folders.key} >= ${key} AND ${folders.key} < ${key} || char(2)
    AND (${folders.path} = ${directoryId} OR ${isInside(folders.path, directoryId)})`;
}

/**
 * Everything inside a folder by name, folder by folder, so a view of the folder's tree keeps
 * each folder's entries together rather than mixing every folder's `1.jpg`: the folders by
 * their keys through `folders_key`, the folder's own first, and each one's entries by name
 * through `entries_parent`, with nothing to sort but names alike. Its folders come first, then
 * the rest, as in every order.
 */
function byName(db: CatalogDatabase, library: number, scope: Scope): ScopeOrder {
  const group = (grp: number) =>
    gathered(
      db,
      sql`SELECT ${entries.entry}, ${entries.kind} FROM ${folders} INDEXED BY folders_key
        JOIN ${entries} INDEXED BY entries_parent
          ON ${entries.parent} = ${folders.folder} AND ${entries.grp} = ${grp}
        WHERE ${foldersOf(library, scope)}
        ORDER BY ${folders.key}, ${folders.folder}, ${entries.nameKey}, ${entries.entry}`,
    );
  const inFolders = group(0);
  const rest = group(1);
  // Write straight into typed arrays so a 2M-entry scope never allocates a boxed JS array copy.
  const entryNumbers = new Int32Array(inFolders.entries.length + rest.entries.length);
  entryNumbers.set(inFolders.entries);
  entryNumbers.set(rest.entries, inFolders.entries.length);
  const kinds = new Uint8Array(inFolders.kinds.length + rest.kinds.length);
  kinds.set(inFolders.kinds);
  kinds.set(rest.kinds, inFolders.kinds.length);
  return { entries: entryNumbers, kinds, withoutValue: 0 };
}

/**
 * Every entry of `scope` in `sort` order, ascending, with each one's kind. SQLite gathers them
 * into JSON arrays in the order the subquery reads them, as it never flattens a subquery with
 * an `ORDER BY` into an aggregate.
 */
export function scopeOrder(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  sort: ScopeSort,
): ScopeOrder {
  if (sort === 'name' && scope.recursive) {
    return byName(db, library, scope);
  }
  const index = isWholeLibrary(scope) ? SORT_INDEXES[sort] : undefined;
  const order = gathered(
    db,
    sql`SELECT ${entries.entry}, ${entries.kind} FROM ${readFrom(scope, index)}
      WHERE ${inScope(library, scope)}
      ORDER BY ${ORDER_BY[sort]}`,
  );
  return {
    entries: new Int32Array(order.entries),
    kinds: new Uint8Array(order.kinds),
    withoutValue: 0,
  };
}
