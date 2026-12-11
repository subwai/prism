import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import type { ScopeSort } from '#repositories/entries/scope-orders';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/**
 * What an order sorts an entry by, as `scope-orders.ts` orders them: its group, folders first,
 * then the sort's value, then its name's key, then its number; in an order of a folder's tree by
 * name, its folder's key and number come before its name. `null` sorts first, as in SQLite.
 */
export type SortKey = readonly (number | string | null)[];

/** The columns of `SortKey` for each sort, on `entries`, in the order the sort compares them. */
const KEY_COLUMNS: Record<ScopeSort, string> = {
  created: 'grp, created_ms, name_key, entry',
  modified: 'grp, modified_ms, name_key, entry',
  name: 'grp, name_key, entry',
  size: 'grp, size, name_key, entry',
  taken: 'grp, coalesce(taken_ms, modified_ms), name_key, entry',
};

const flatKeys = Object.fromEntries(
  Object.entries(KEY_COLUMNS).map(([sort, columns]) => [
    sort,
    preparedOnce((db) => {
      const statement = prepareStatement(db, `SELECT ${columns} FROM entries WHERE entry = ?`);
      statement.setReturnArrays(true);
      return statement;
    }),
  ]),
) as Record<ScopeSort, ReturnType<typeof preparedOnce<ReturnType<typeof prepareStatement>>>>;

const treeNameKeys = preparedOnce((db) => {
  const statement = prepareStatement(
    db,
    `SELECT entries.grp, folders.key, folders.folder, entries.name_key, entries.entry
     FROM entries JOIN folders ON folders.folder = entries.parent WHERE entries.entry = ?`,
  );
  statement.setReturnArrays(true);
  return statement;
});

/**
 * The key `sort` orders the entry numbered `entry` by, in a scope of one folder, or of its tree if
 * `recursive`; see `SortKey`. Prepared once, as placing an entry in an order of millions reads
 * about 21 keys.
 */
export function entrySortKey(
  db: CatalogDatabase,
  { entry, sort, recursive }: { entry: number; sort: ScopeSort; recursive: boolean },
): SortKey {
  const statement = sort === 'name' && recursive ? treeNameKeys(db) : flatKeys[sort](db);
  return (statement.get(entry) as unknown as SortKey | undefined) ?? [];
}
