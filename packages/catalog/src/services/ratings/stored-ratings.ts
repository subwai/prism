import { type CatalogDatabase, catalogDatabase, transaction } from '#database/catalog-database';
import type { CatalogConnections } from '#database/connections';
import { advanceChangeNumber, nextChangeNumber } from '#repositories/catalog-meta';
import { findInScope } from '#repositories/entries/entries';
import {
  folderRatingsAt,
  folderRatingsInside,
  moveFolderRatings,
  storeFolderRating,
  unstoreFolderRating,
} from '#repositories/folder-ratings';
import type { Scope } from '#repositories/queries/scope';
import {
  moveRatings,
  ratingsAt,
  type RatingsDatabase,
  ratingsInside,
  storeRating,
  unstoreRating,
} from '#repositories/ratings';
import { keepsRatingInFile, type PhotoEntry, type Rating } from '@prism/shared';
import { entryIdOfRelativePath, fileOfEntry } from '@prism/shared/entry-files';
import path from 'node:path';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/**
 * Where folder ratings live: either in the shared `ratings.db` file keyed by absolute path
 * (`kind: 'file'`), or inside a standalone per-host catalog's `folder_ratings` table keyed by
 * library-relative path (`kind: 'embedded'`).
 */
export type StoredRatings =
  | { kind: 'file'; db: RatingsDatabase; root: string }
  | { kind: 'embedded'; db: CatalogDatabase; library: number };

/** Builds the `StoredRatings` handle appropriate for `connections`. */
export function storedRatingsOf(
  connections: CatalogConnections,
  root: string,
  library: number,
): StoredRatings {
  switch (connections.kind) {
    case 'shared': {
      return { db: catalogDatabase(connections.ratings), kind: 'file', root };
    }
    case 'standalone': {
      return { db: catalogDatabase(connections.index), kind: 'embedded', library };
    }
    default: {
      return connections satisfies never;
    }
  }
}

// The ratings file keeps each rating by the full path of its entry on this system, so it reads
// the same as before entry IDs used `/` on every system.

/** Where the entry `id` is on disk. */
function pathOf(root: string, id: string) {
  return fileOfEntry(root, id);
}

/** The ID of the entry at `file`, inside the library's folder. */
function idOf(root: string, file: string) {
  return entryIdOfRelativePath(path.relative(root, file));
}

/** The ratings kept of entries inside the library, by ID. */
function keptInside(stored: StoredRatings): Map<string, Rating> {
  switch (stored.kind) {
    case 'file': {
      return new Map(
        ratingsInside(stored.db, stored.root).map(({ path: file, rating }) => [
          idOf(stored.root, file),
          rating,
        ]),
      );
    }
    case 'embedded': {
      return new Map(
        folderRatingsInside(stored.db, stored.library).map(({ path: folderPath, rating }) => [
          folderPath,
          rating,
        ]),
      );
    }
    default: {
      return stored satisfies never;
    }
  }
}

/** The stored folder ratings of `folderIds`, by folder ID. */
export function storedRatingsAt(
  stored: StoredRatings,
  folderIds: readonly string[],
): Map<string, Rating> {
  if (folderIds.length === 0) {
    return new Map();
  }
  return new Map<string, Rating>(
    stored.kind === 'file'
      ? ratingsAt(
          stored.db,
          folderIds.map((id) => pathOf(stored.root, id)),
        ).map(({ path: file, rating }) => [idOf(stored.root, file), rating])
      : folderRatingsAt(stored.db, stored.library, [...folderIds]).map(
          ({ path: folderPath, rating }) => [folderPath, rating],
        ),
  );
}

/**
 * `entries` with the ratings kept of those that keep none in a file of their own, which are
 * folders.
 */
export function withStoredRatings(stored: StoredRatings, entries: PhotoEntry[]): PhotoEntry[] {
  const unrated = entries.filter((entry) => !keepsRatingInFile(entry));
  if (unrated.length === 0) {
    return entries;
  }
  const kept = storedRatingsAt(
    stored,
    unrated.map((entry) => entry.id),
  );
  return entries.map((entry) => {
    const rating = keepsRatingInFile(entry) ? undefined : kept.get(entry.id);
    return rating === undefined ? entry : { ...entry, rating };
  });
}

/** The entries whose ratings are stored externally or in `folder_ratings`, by number. */
export function storedEntryRatings(
  db: CatalogDatabase,
  library: number,
  stored: StoredRatings,
): { entry: number; rating: Rating }[] {
  const kept = keptInside(stored);
  if (kept.size === 0) {
    return [];
  }
  return findInScope(db, library, { directoryId: '.', recursive: true }, [...kept.keys()]).flatMap(
    (found) => {
      const rating = kept.get(found.id);
      return rating === undefined || keepsRatingInFile(found)
        ? []
        : [{ entry: found.entry, rating }];
    },
  );
}

/** How many entries of `scope` have stored folder ratings of each number of stars. */
export function countStored(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  stored: StoredRatings,
): { rating: Rating; count: number }[] {
  const kept = keptInside(stored);
  const counts = new Map<Rating, number>();
  if (kept.size === 0) {
    return [];
  }
  for (const entry of findInScope(db, library, scope, [...kept.keys()])) {
    const rating = kept.get(entry.id);
    if (rating !== undefined && !keepsRatingInFile(entry)) {
      counts.set(rating, (counts.get(rating) ?? 0) + 1);
    }
  }
  return [...counts].map(([rating, count]) => ({ count, rating }));
}

/**
 * Keeps the rating of the entry `id`, or with `null` forgets it. For embedded folder ratings,
 * stamps a change number only when the rating value actually changes.
 */
export function rateStored(stored: StoredRatings, id: string, rating: Rating | null): void {
  switch (stored.kind) {
    case 'file': {
      const file = pathOf(stored.root, id);
      if (rating === null) {
        unstoreRating(stored.db, file);
      } else {
        storeRating(stored.db, { path: file, ratedMs: Date.now(), rating });
      }
      break;
    }
    case 'embedded': {
      transaction(stored.db, () => {
        const changeNumber = nextChangeNumber(stored.db);
        const changed =
          rating === null
            ? unstoreFolderRating(stored.db, stored.library, id)
            : storeFolderRating(
                stored.db,
                stored.library,
                { path: id, ratedMs: Date.now(), rating },
                changeNumber,
              );
        if (changed) {
          advanceChangeNumber(stored.db, changeNumber);
        }
      });
      break;
    }
    default: {
      stored satisfies never;
    }
  }
}

/** Moves the ratings kept of the entry `from`, and everything inside it, to `to`. */
export function moveStored(stored: StoredRatings, from: string, to: string): void {
  switch (stored.kind) {
    case 'file': {
      moveRatings(stored.db, pathOf(stored.root, from), pathOf(stored.root, to));
      break;
    }
    case 'embedded': {
      transaction(stored.db, () => {
        const changeNumber = nextChangeNumber(stored.db);
        if (moveFolderRatings(stored.db, stored.library, from, to, changeNumber)) {
          advanceChangeNumber(stored.db, changeNumber);
        }
      });
      break;
    }
    default: {
      stored satisfies never;
    }
  }
}
