import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import type { CatalogConnections } from '#database/connections';
import { entriesByNumber } from '#repositories/entries/photo-entries';
import { type Overlay, overlayOf } from '#services/outbox/overlay';
import { withPendingEdits } from '#services/outbox/pending-edits';
import {
  type StoredRatings,
  storedRatingsOf,
  withStoredRatings,
} from '#services/ratings/stored-ratings';
import { withSummaries } from '#services/tree/read-summaries';
import type { ViewFile } from '#services/views/view-files';
import type { PhotoEntry } from '@prism/shared';

/**
 * A view's order as of one version, how many photos it holds still lack details, and how many
 * files its scope holds that no view shows. Version 0 is a view not made yet.
 */
export interface ViewVersion {
  version: number;
  count: number;
  unread: number;
  unsupported: number;
}

/**
 * What the details queue needs of a view to pick the photos to read next. The reader keeps the
 * views and tells the writer, which keeps the queue, of each as it changes.
 */
export interface ViewOrder {
  viewId: string;
  version: number;
  /** In memory both threads share, so telling the writer of a view copies none of it. */
  entries: Int32Array;
  /** The rows the window last asked for, whose photos are read first. */
  shown: number[];
  usedAt: number;
  /** Whether its sort, filters or search read photos' details, which are then read in its order. */
  readsDetails: boolean;
}

/** Entries of a view from `start`, as `CatalogViews.files` reads them; `whole` if all of them. */
export interface ViewFileRange {
  files: ViewFile[];
  start: number;
  whole: boolean;
}

/** The library the views are of. */
export interface ViewSources {
  db: CatalogDatabase;
  library: number;
  /** The ratings of entries that keep none in a file of their own. */
  stored: StoredRatings;
  /** This Mac's pending edits and adds, which views lay over the catalog. */
  overlay: Overlay;
}

/** What views of the library numbered `library` at `root` read through `connections`. */
export function viewSources(
  connections: CatalogConnections,
  root: string,
  library: number,
): ViewSources {
  return {
    db: catalogDatabase(connections.index),
    library,
    overlay: overlayOf(connections, library),
    stored: storedRatingsOf(connections, root, library),
  };
}

/**
 * The entries numbered `numbers`, in that order, as the window shows them: with their ratings,
 * as pending notes leave them, the pending adds among them, and folders' tiles.
 */
export function rowsOf(
  sources: ViewSources,
  numbers: number[],
  excludedFolders: readonly string[],
): PhotoEntry[] {
  const { db, library, overlay, stored } = sources;
  const catalog = entriesByNumber(
    db,
    numbers.filter((entry) => entry >= 0),
  );
  const adds = overlay.addsByNumber(numbers.filter((entry) => entry < 0));
  const found = numbers.flatMap((entry) => catalog.get(entry) ?? adds.get(entry) ?? []);
  const rated = withStoredRatings(stored, found);
  const edited = withPendingEdits(overlay.editsAt(rated.map(({ id }) => id)), rated);
  return withSummaries(db, library, edited, excludedFolders);
}
