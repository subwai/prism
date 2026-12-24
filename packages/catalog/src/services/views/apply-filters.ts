import { largestEntryNumber } from '#repositories/entries/entries';
import { entriesNamed, entriesWithValues, entryRatings } from '#repositories/entries/filters';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import { entriesWithAtLeast } from '#repositories/entries/site-counts';
import { allTags, photosTagged } from '#repositories/entry-tags';
import type { PendingAdd } from '#repositories/outbox/adds';
import { KIND_CODES, nameFold } from '#repositories/queries/codes';
import type { Scope } from '#repositories/queries/scope';
import { type ViewChanges, viewNumberOfAdd } from '#services/outbox/overlay';
import { storedEntryRatings } from '#services/ratings/stored-ratings';
import type { ViewSources } from '#services/views/catalog-views';
import { entrySetOf } from '#services/views/entry-set';
import {
  FILTER_FIELDS,
  FORMAT_LABELS,
  isPathHidden,
  passesRatingFilter,
  type PhotoEntry,
  type RatingFilter,
  RATINGS,
  SITE_COUNTS,
  type ViewEntryKinds,
  type ViewSpec,
} from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

type Kind = PhotoEntry['kind'];

// The kinds each view shows.
const SHOWN: Record<ViewEntryKinds, Kind[]> = {
  all: ['directory', 'image', 'video'],
  images: ['image'],
  media: ['image', 'video'],
};
const FORMAT_KINDS = new Map(
  Object.entries(FORMAT_LABELS).map(([kind, format]) => [format, kind as Kind]),
);

/** What `filterSets` reads: the library, the view's scope and spec, and the outbox's changes. */
interface FilterSources {
  sources: ViewSources;
  scope: Scope;
  spec: ViewSpec;
  changes: ViewChanges;
}

/**
 * The entries a rating filter lets through, each of `values` letting through what it passes:
 * rated in their files or in the ratings file, or, for `unrated`, in neither, as pending notes
 * leave them.
 */
function ratingSet(
  { db, library, stored }: ViewSources,
  { values, size, changes }: { values: RatingFilter[]; size: number; changes: ViewChanges },
) {
  // Each entry's stars, 0 for none, and whether the filter lets each number of stars through.
  const stars = new Uint8Array(size + 1);
  for (const { entry, rating } of [
    ...entryRatings(db, library),
    ...storedEntryRatings(db, library, stored),
  ]) {
    stars[entry] = rating;
  }
  for (const [entry, rating] of changes.ratings) {
    stars[entry] = rating ?? 0;
  }
  const passes = [undefined, ...RATINGS].map((rating) =>
    values.some((value) => passesRatingFilter(value, rating)) ? 1 : 0,
  );
  const set = new Uint8Array(size + 1);
  for (let entry = 0; entry <= size; entry += 1) {
    set[entry] = passes[stars[entry] ?? 0] ?? 0;
  }
  return set;
}

/** The kinds a view shows, as a flag per kind code. */
export function shownKinds({ show, filter }: ViewSpec): Uint8Array {
  let kinds = SHOWN[show];
  // Folders have none of the values filters choose, but for ratings.
  if (FILTER_FIELDS.some((field) => field !== 'rating' && filter[field].length > 0)) {
    kinds = kinds.filter((kind) => kind !== 'directory');
  }
  if (filter.format.length > 0) {
    const formats = new Set(filter.format.map((format) => FORMAT_KINDS.get(format)));
    kinds = kinds.filter((kind) => formats.has(kind));
  }
  const shown = new Uint8Array(Object.keys(KIND_CODES).length);
  for (const kind of kinds) {
    shown[KIND_CODES[kind]] = 1;
  }
  return shown;
}

/**
 * The entries a search for `text` matches: by name, as pending renames leave the names, or by a
 * tag. `text` is lowercase already.
 */
function searchSet(
  { db, library }: ViewSources,
  {
    scope,
    text,
    size,
    changes,
  }: { scope: Scope; text: string; size: number; changes: ViewChanges },
) {
  const named = entrySetOf(entriesNamed(db, library, scope, text), size);
  for (const { entry, newName } of changes.renamed) {
    named[entry] = nameFold(newName ?? '').includes(nameFold(text)) ? 1 : 0;
  }
  // A search matches photos' tags as well as names.
  const tags = allTags(db, library).filter((tag) => tag.toLocaleLowerCase().includes(text));
  for (const entry of tags.length > 0 ? photosTagged(db, library, tags) : []) {
    named[entry] = 1;
  }
  return named;
}

/**
 * The sets of entries a view's search and filters let through, every one of which an entry
 * must be in, as pending notes leave the entries. Each comes from an index of its own, rather
 * than one query per combination, which SQLite plans badly.
 */
export function filterSets({ sources, scope, spec, changes }: FilterSources): Uint8Array[] {
  const { db, library } = sources;
  const { filter, search } = spec;
  const size = largestEntryNumber(db);
  const sets: Uint8Array[] = [];
  if (filter.rating.length > 0) {
    const values = filter.rating as RatingFilter[];
    sets.push(ratingSet(sources, { changes, size, values }));
  }
  for (const field of ['camera', 'lens'] as const) {
    if (filter[field].length > 0) {
      sets.push(entrySetOf(entriesWithValues(db, library, scope, field, filter[field]), size));
    }
  }
  if (filter.tag.length > 0) {
    sets.push(entrySetOf(photosTagged(db, library, filter.tag), size));
  }
  for (const count of SITE_COUNTS) {
    if (filter[count].length > 0) {
      // An entry with any one of the minimums passes, so with at least the lowest.
      const minimum = Math.min(...filter[count].map(Number));
      sets.push(entrySetOf(entriesWithAtLeast(db, library, scope, { count, minimum }), size));
    }
  }
  const text = search.trim().toLocaleLowerCase();
  if (text) {
    sets.push(searchSet(sources, { changes, scope, size, text }));
  }
  return sets;
}

/**
 * The view numbers of the pending `adds` a view's search and filters let through. A new file has
 * no details yet, so a filter by any of them leaves adds out; a search matches their names.
 * Adds inside locked hidden folders are left out too.
 */
export function passingAdds(
  { filter, search }: ViewSpec,
  adds: PendingAdd[],
  excludedFolders: ReadonlySet<string> = new Set(),
): Set<number> {
  const filtered = FILTER_FIELDS.some((field) => field !== 'format' && filter[field].length > 0);
  if (filtered) {
    return new Set();
  }
  const text = nameFold(search.trim());
  return new Set(
    adds
      .filter(
        ({ folderPath, name }) =>
          !isPathHidden(excludedFolders, folderPath) && (!text || nameFold(name).includes(text)),
      )
      .map(({ add }) => viewNumberOfAdd(add)),
  );
}

/** Whether the entry `entry` is in every one of `sets`. */
function inEvery(sets: Uint8Array[], entry: number) {
  for (const set of sets) {
    if (set[entry] !== 1) {
      return false;
    }
  }
  return true;
}

/** What a view lets through of its scope's order; see `applyFilters`. */
interface Filters {
  /** A flag per kind code; see `shownKinds`. */
  shown: Uint8Array;
  /** The sets of entries every one of which an entry must be in; see `filterSets`. */
  sets: Uint8Array[];
  /** Entry numbers belonging to locked hidden folders, excluded while locked. */
  excluded?: Uint8Array | null;
  /** The view numbers of the pending adds it shows; see `passingAdds`. */
  adds: ReadonlySet<number>;
  descending: boolean;
}

/**
 * The entries of `order` a view shows: those of the kinds it shows, in every one of `sets`, not
 * in `excluded`, and the pending adds it lets through. Folders come first either way, and entries
 * without what the order sorts by last, so a descending view reverses the folders and the entries
 * between on their own.
 */
export function applyFilters(
  { entries, kinds, withoutValue }: ScopeOrder,
  { shown, sets, excluded, adds, descending }: Filters,
): Int32Array {
  const made = new Int32Array(entries.length);
  let count = 0;
  let folders = 0;
  const firstWithoutValue = entries.length - withoutValue;
  let shownWithoutValue = 0;
  // A plain loop: this runs over every entry of a scope, up to millions, each time a view is
  // made, and an iterator's pair and a callback per entry more than double its time.
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? 0;
    const kind = kinds[index] ?? KIND_CODES.file;
    // Adds have numbers below every entry's, which no set holds; see `viewNumberOfAdd`.
    if (excluded && entry >= 0 && excluded[entry] === 1) {
      continue;
    }
    const passes = entry < 0 ? adds.has(entry) : inEvery(sets, entry);
    if (shown[kind] !== 1 || !passes) {
      continue;
    }
    made[count] = entry;
    count += 1;
    if (kind === KIND_CODES.directory) {
      folders += 1;
    }
    if (index >= firstWithoutValue) {
      shownWithoutValue += 1;
    }
  }
  const result = made.subarray(0, count);
  if (descending) {
    result.subarray(0, folders).reverse();
    result.subarray(folders, count - shownWithoutValue).reverse();
  }
  return result;
}

/** How many entries of a scope are files no view shows, as their formats are unsupported. */
export function countUnsupported(
  { entries, kinds }: ScopeOrder,
  excluded?: Uint8Array | null,
): number {
  let count = 0;
  // A plain loop, as in `applyFilters`: a scope can hold millions of entries.
  for (let index = 0; index < kinds.length; index += 1) {
    if (kinds[index] !== KIND_CODES.file) {
      continue;
    }
    const entry = entries[index] ?? 0;
    if (excluded && entry >= 0 && excluded[entry] === 1) {
      continue;
    }
    count += 1;
  }
  return count;
}
