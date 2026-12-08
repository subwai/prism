import type { CatalogDatabase } from '#database/catalog-database';
import { largestEntryNumber } from '#repositories/entries/entries';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import { entriesBySiteCount } from '#repositories/entries/site-counts';
import { KIND_CODES } from '#repositories/queries/codes';
import type { Scope } from '#repositories/queries/scope';
import { entrySetOf } from '#services/views/entry-set';
import type { SiteCount } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.
// Site counts are what the site a photo or video was saved from counted of it.

/** How many entries `order` starts with that are folders, which every order puts first. */
function countFolders({ kinds }: ScopeOrder) {
  let folders = 0;
  while (kinds[folders] === KIND_CODES.directory) {
    folders += 1;
  }
  return folders;
}

/**
 * A scope's order by a site's `count`: its folders first, by name, as in every order, then the
 * files that have the count, by it, then the files without it, by name, which stay last whichever
 * the direction.
 *
 * It is made from `byName`, the scope's order by name, which views often have already, and the
 * few files with the count, read through the count's own index. Sorting a library of 1.9 million
 * entries by the count in one query took 1.7 s, as SQLite sorted every entry; read from the
 * order by name, which takes about 0.6 s to make, it takes a few milliseconds more.
 */
export function siteCountOrder(
  db: CatalogDatabase,
  { library, scope, count }: { library: number; scope: Scope; count: SiteCount },
  byName: ScopeOrder,
): ScopeOrder {
  const counted = entriesBySiteCount(db, library, scope, count);
  const isCounted = entrySetOf(counted.entries, largestEntryNumber(db));
  const length = byName.entries.length + counted.entries.length;
  const entries = new Int32Array(length);
  const kinds = new Uint8Array(length);
  const folders = countFolders(byName);
  entries.set(byName.entries.subarray(0, folders));
  kinds.set(byName.kinds.subarray(0, folders));
  entries.set(counted.entries, folders);
  kinds.set(counted.kinds, folders);
  let end = folders + counted.entries.length;
  // A plain loop: a scope can hold millions of entries.
  for (let index = folders; index < byName.entries.length; index += 1) {
    const entry = byName.entries[index] ?? 0;
    if (isCounted[entry] !== 1) {
      entries[end] = entry;
      kinds[end] = byName.kinds[index] ?? KIND_CODES.file;
      end += 1;
    }
  }
  return {
    entries: entries.subarray(0, end),
    kinds: kinds.subarray(0, end),
    withoutValue: end - folders - counted.entries.length,
  };
}
