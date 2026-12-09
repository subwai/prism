import type { CatalogDatabase } from '#database/catalog-database';
import { largestEntryNumber } from '#repositories/entries/entries';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import { entriesBySiteCount } from '#repositories/entries/site-counts';
import { KIND_CODES } from '#repositories/queries/codes';
import type { Scope } from '#repositories/queries/scope';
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

/** Each entry's place in `order`, by the entry's number, or -1 for an entry not in it. */
function placesIn({ entries }: ScopeOrder, largestEntry: number): Int32Array {
  const places = new Int32Array(largestEntry + 1).fill(-1);
  // A plain loop: a scope can hold millions of entries.
  for (let place = 0; place < entries.length; place += 1) {
    places[entries[place] ?? 0] = place;
  }
  return places;
}

/**
 * The places in the order by name of the entries `counted` lists by their counts, those with equal
 * counts by name, which is by their places. An entry the order by name lacks, as one listed
 * between the two reads, is left out.
 */
function countedPlaces(
  counted: { entries: number[]; values: number[] },
  places: Int32Array,
): Int32Array {
  const found = new Int32Array(counted.entries.length);
  let length = 0;
  let sameCountFrom = 0;
  for (let index = 0; index < counted.entries.length; index += 1) {
    const place = places[counted.entries[index] ?? 0] ?? -1;
    if (place === -1) {
      continue;
    }
    if (length > 0 && counted.values[index] !== counted.values[index - 1]) {
      found.subarray(sameCountFrom, length).sort();
      sameCountFrom = length;
    }
    found[length] = place;
    length += 1;
  }
  found.subarray(sameCountFrom, length).sort();
  return found.subarray(0, length);
}

/**
 * A scope's order by a site's `count`: its folders first, by name, as in every order, then the
 * files that have the count, by it, and by name where it is equal, then the files without it, by
 * name, which stay last whichever the direction.
 *
 * It is made from `byName`, the scope's order by name, which views often have already, and the
 * files with the count, read through the count's own index, which holds only the count and the
 * entry's number. Sorting a library of 1.9 million entries by the count in one query took 1.7 s
 * with no counts, and 2.5 s with every file counted, as SQLite sorted every entry.
 */
export function siteCountOrder(
  db: CatalogDatabase,
  { library, scope, count }: { library: number; scope: Scope; count: SiteCount },
  byName: ScopeOrder,
): ScopeOrder {
  const counted = countedPlaces(
    entriesBySiteCount(db, library, scope, count),
    placesIn(byName, largestEntryNumber(db)),
  );
  const isCounted = new Uint8Array(byName.entries.length);
  const entries = new Int32Array(byName.entries.length);
  const kinds = new Uint8Array(byName.entries.length);
  let end = 0;
  const take = (place: number) => {
    entries[end] = byName.entries[place] ?? 0;
    kinds[end] = byName.kinds[place] ?? KIND_CODES.file;
    end += 1;
  };
  const folders = countFolders(byName);
  // Plain loops: a scope can hold millions of entries.
  for (let place = 0; place < folders; place += 1) {
    take(place);
  }
  for (const place of counted) {
    isCounted[place] = 1;
    take(place);
  }
  for (let place = folders; place < byName.entries.length; place += 1) {
    if (isCounted[place] !== 1) {
      take(place);
    }
  }
  return { entries, kinds, withoutValue: end - folders - counted.length };
}
