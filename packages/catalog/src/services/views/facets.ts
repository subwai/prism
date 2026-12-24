import type { CatalogDatabase } from '#database/catalog-database';
import {
  countMedia,
  countRateable,
  countRatings,
  countValues,
} from '#repositories/entries/filters';
import { existingFoldersAt } from '#repositories/entries/hidden-entries';
import { countAtLeast } from '#repositories/entries/site-counts';
import { countTags } from '#repositories/entry-tags';
import { kindOf } from '#repositories/queries/codes';
import type { Scope } from '#repositories/queries/scope';
import { countStored, type StoredRatings, storedRatingsAt } from '#services/ratings/stored-ratings';
import {
  compareNames,
  type FilterChoice,
  FORMAT_LABELS,
  isInsideFolder,
  isPathHidden,
  parentIdOf,
  passesRatingFilter,
  type Rating,
  RATING_FILTERS,
  SITE_COUNT_MINIMUMS,
  type SiteCount,
  topLevelHiddenFolders,
  type ViewFacets,
} from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.
// Facets are the values a view can be filtered by, such as its cameras, with how many photos have
// each.

function emptyFacets(): ViewFacets['fields'] {
  return {
    approval: [],
    camera: [],
    format: [],
    lens: [],
    likes: [],
    likesPerView: [],
    rating: [],
    tag: [],
    views: [],
  };
}

function sorted(choices: FilterChoice[]) {
  return choices.toSorted((left, right) => compareNames(left.value, right.value));
}

/** Subtracts `hidden` counts from `total` counts, keeping choices with a positive count. */
function subtractChoices(total: FilterChoice[], hidden: FilterChoice[]): FilterChoice[] {
  if (hidden.length === 0) {
    return total;
  }
  const removed = new Map(hidden.map(({ count, value }) => [value, count]));
  return total.flatMap(({ count, value }) => {
    const remaining = count - (removed.get(value) ?? 0);
    return remaining > 0 ? [{ count: remaining, value }] : [];
  });
}

/**
 * Subtracts every hidden subtree's counts from `total`, preserving order and dropping any choice
 * whose count reaches zero.
 */
function subtractAll(
  total: ViewFacets['fields'],
  hiddenList: ViewFacets['fields'][],
): ViewFacets['fields'] {
  let result = total;
  for (const hidden of hiddenList) {
    result = {
      approval: subtractChoices(result.approval, hidden.approval),
      camera: subtractChoices(result.camera, hidden.camera),
      format: subtractChoices(result.format, hidden.format),
      lens: subtractChoices(result.lens, hidden.lens),
      likes: subtractChoices(result.likes, hidden.likes),
      likesPerView: subtractChoices(result.likesPerView, hidden.likesPerView),
      rating: subtractChoices(result.rating, hidden.rating),
      tag: subtractChoices(result.tag, hidden.tag),
      views: subtractChoices(result.views, hidden.views),
    };
  }
  return result;
}

/**
 * How many entries of `scope` each rating filter lets through, in `RATING_FILTERS`' order,
 * leaving out those that let none through. What is not rated counts as unrated, folders too,
 * as a rating filter keeps folders.
 */
function ratingChoicesFrom(
  counts: { rating: Rating; count: number }[],
  rateable: number,
): FilterChoice[] {
  const rated = counts.reduce((total, { count }) => total + count, 0);
  const unrated = Math.max(0, rateable - rated);
  return RATING_FILTERS.flatMap((value) => {
    const count =
      value === 'unrated'
        ? unrated
        : counts
            .filter(({ rating }) => passesRatingFilter(value, rating))
            .reduce((total, { count: each }) => total + each, 0);
    return count > 0 ? [{ count, value }] : [];
  });
}

function ratingChoices(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  stored: StoredRatings,
): FilterChoice[] {
  const counts = [...countRatings(db, library, scope), ...countStored(db, library, scope, stored)];
  return ratingChoicesFrom(counts, countRateable(db, library, scope));
}

/**
 * Rating choices representing just the hidden folder rows themselves (not their children), which
 * live inside their parent folder and therefore aren't included in `{ directoryId: h, recursive: true }`.
 */
function hiddenFolderSelfRatingChoices(
  db: CatalogDatabase,
  library: number,
  folderIds: string[],
  stored: StoredRatings,
): FilterChoice[] {
  const existing = existingFoldersAt(db, library, folderIds);
  if (existing.length === 0) {
    return [];
  }
  const ratings = storedRatingsAt(stored, existing);
  const counts = [...ratings.values()].map((rating) => ({ count: 1, rating }));
  return ratingChoicesFrom(counts, existing.length);
}

/**
 * How many entries of `scope` have at least each minimum a filter of `count` offers, highest
 * first, leaving out those that let none through.
 */
function minimumChoices(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  count: SiteCount,
): FilterChoice[] {
  const values = SITE_COUNT_MINIMUMS[count];
  const counts = countAtLeast(db, library, scope, { count, minimums: values.map(Number) });
  return values.flatMap((value, place) => {
    const passing = counts[place] ?? 0;
    return passing > 0 ? [{ count: passing, value }] : [];
  });
}

function rawFacetsOf(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  stored: StoredRatings,
): ViewFacets['fields'] {
  const formats = countMedia(db, library, scope).flatMap(({ kind, count }) => {
    const value = FORMAT_LABELS[kindOf(kind)];
    return value ? [{ count, value }] : [];
  });
  return {
    approval: minimumChoices(db, library, scope, 'approval'),
    camera: sorted(countValues(db, library, scope, 'camera')),
    format: sorted(formats),
    lens: sorted(countValues(db, library, scope, 'lens')),
    likes: minimumChoices(db, library, scope, 'likes'),
    likesPerView: minimumChoices(db, library, scope, 'likesPerView'),
    rating: ratingChoices(db, library, scope, stored),
    tag: sorted(countTags(db, library, scope)),
    views: minimumChoices(db, library, scope, 'views'),
  };
}

/**
 * What `scope` holds of each value to filter by, leaving out anything inside `excludedFolders`.
 * Uses inclusion–exclusion subtraction over the disjoint top-level hidden subtrees so every query
 * keeps its existing `INDEXED BY` plan without scanning the whole library.
 */
export function facetsOf(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  stored: StoredRatings,
  excludedFolders: readonly string[] = [],
): ViewFacets['fields'] {
  if (excludedFolders.length === 0) {
    return rawFacetsOf(db, library, scope, stored);
  }
  const top = topLevelHiddenFolders(excludedFolders);
  if (top.length === 0) {
    return rawFacetsOf(db, library, scope, stored);
  }
  const hiddenSet = new Set(top);
  if (isPathHidden(hiddenSet, scope.directoryId)) {
    return emptyFacets();
  }
  const total = rawFacetsOf(db, library, scope, stored);
  if (!scope.recursive) {
    // Direct views only include hidden folders themselves (not their children), which only
    // participate in rating facets.
    const directHidden = top.filter((id) => parentIdOf(id) === scope.directoryId);
    if (directHidden.length === 0) {
      return total;
    }
    const selfRatings = hiddenFolderSelfRatingChoices(db, library, directHidden, stored);
    return { ...total, rating: subtractChoices(total.rating, selfRatings) };
  }
  const inside = top.filter((id) => isInsideFolder(id, scope.directoryId));
  if (inside.length === 0) {
    return total;
  }
  const hiddenSubtrees = inside.map((directoryId) =>
    rawFacetsOf(db, library, { directoryId, recursive: true }, stored),
  );
  const selfRatings = hiddenFolderSelfRatingChoices(db, library, inside, stored);
  const subtracted = subtractAll(total, hiddenSubtrees);
  return { ...subtracted, rating: subtractChoices(subtracted.rating, selfRatings) };
}
