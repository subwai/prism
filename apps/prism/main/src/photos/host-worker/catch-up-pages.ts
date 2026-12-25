import type { AffectedTreeFolders } from '#photos/host-worker/change-page-adapter';
import {
  type CatalogMeta,
  CATCH_UP_SNAPSHOT_RATIO,
  type CatchUpApplyResult,
  type CatchUpPage,
  type CatchUpPageRequest,
  type CatchUpPageResult,
  DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
  type FolderRename,
  type SnapshotRequiredReason,
} from '@prism/catalog';
import { parentIdOf } from '@prism/shared';

/**
 * Maximum catch-up pages applied in-place on the open catalog writer thread.
 * Bounds buffered rows (at most 2 × 4,096) and writer transactions while avoiding a file clone,
 * thread teardown, and cold view rebuild for live incremental pushes and background EXIF updates.
 */
export const DEFAULT_MAX_IN_PLACE_PAGES = 2;

/** Decision from fetching the initial catch-up page window. */
export type InitialCatchUpPages =
  | { kind: 'upToDate' }
  | { kind: 'requiresSnapshot'; reason: SnapshotRequiredReason }
  | { kind: 'readyInPlace'; pages: CatchUpPage[] }
  | { kind: 'needsFileSwap'; prefetched: CatchUpPage[] };

function pageIsEmpty(page: CatchUpPage): boolean {
  return (
    page.folders.length === 0 &&
    page.entries.length === 0 &&
    page.entryTags.length === 0 &&
    page.folderRatings.length === 0 &&
    page.indexedFolders.length === 0 &&
    page.removedRows.length === 0 &&
    page.librarySummary === null
  );
}

/** Counts non-details-only structural changes in `page` for the 10% snapshot threshold check. */
function structuralRowCount(page: CatchUpPage): number {
  let count = page.folders.length;
  for (const entry of page.entries) {
    if (entry.detailsOnly === 0) {
      count += 1;
    }
  }
  for (const removed of page.removedRows) {
    if (removed.entityKind === 'entry' || removed.entityKind === 'folder') {
      count += 1;
    }
  }
  return count;
}

function exceedsSnapshotRatio(structuralRows: number, totalEntries: number): boolean {
  return (
    totalEntries >= DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO &&
    structuralRows > Math.floor(totalEntries * CATCH_UP_SNAPSHOT_RATIO)
  );
}

/**
 * Fetches up to `maxInPlacePages` catch-up pages to decide whether the pass can apply in-place on
 * the open catalog writer thread or must fall back to a copy-on-write clone-and-swap on disk.
 */
export async function fetchInitialCatchUpPages(params: {
  atAnySize: boolean;
  batchSize: number;
  fetchNetworkPage: (request: CatchUpPageRequest) => Promise<CatchUpPageResult>;
  localMeta: CatalogMeta;
  maxInPlacePages: number;
}): Promise<InitialCatchUpPages> {
  const { atAnySize, batchSize, fetchNetworkPage, localMeta, maxInPlacePages } = params;
  const firstResult = await fetchNetworkPage({
    expectedEpoch: localMeta.epoch,
    limit: batchSize,
    sinceChangeNumber: localMeta.changeNumber,
  });
  if (firstResult.kind === 'requiresSnapshot') {
    return { kind: 'requiresSnapshot', reason: firstResult.reason };
  }

  const { page: firstPage } = firstResult;
  if (
    !firstPage.hasMore &&
    pageIsEmpty(firstPage) &&
    firstPage.toChangeNumber <= localMeta.changeNumber
  ) {
    return { kind: 'upToDate' };
  }

  const pages: CatchUpPage[] = [firstPage];
  let structuralRows = structuralRowCount(firstPage);
  if (!atAnySize && exceedsSnapshotRatio(structuralRows, firstPage.totalEntries)) {
    return { kind: 'requiresSnapshot', reason: 'tooManyChanges' };
  }

  let currentPage = firstPage;
  while (currentPage.hasMore && currentPage.nextCursor && pages.length < maxInPlacePages) {
    const nextResult = await fetchNetworkPage({
      cursor: currentPage.nextCursor,
      expectedEpoch: localMeta.epoch,
      limit: batchSize,
      sinceChangeNumber: localMeta.changeNumber,
      upToChangeNumber: firstPage.toChangeNumber,
    });
    if (nextResult.kind === 'requiresSnapshot') {
      return { kind: 'requiresSnapshot', reason: nextResult.reason };
    }
    currentPage = nextResult.page;
    pages.push(currentPage);
    structuralRows += structuralRowCount(currentPage);
    if (!atAnySize && exceedsSnapshotRatio(structuralRows, firstPage.totalEntries)) {
      return { kind: 'requiresSnapshot', reason: 'tooManyChanges' };
    }
  }

  if ((!currentPage.hasMore || !currentPage.nextCursor) && pages.length <= maxInPlacePages) {
    return { kind: 'readyInPlace', pages };
  }
  return { kind: 'needsFileSwap', prefetched: pages };
}

/** Catch-up update summary emitted to `host-worker` after a catch-up pass completes. */
export interface CatchUpSyncUpdate {
  folders: string[];
  hasRemovedFolders: boolean;
  kind: 'catchUp';
  onlyDetails: boolean;
  tiles: string[];
  treeChanged: boolean;
  /** See `CatchUpApplyResult.vacatedFolders`. */
  vacatedFolders: string[];
  renamedFolders: FolderRename[];
  /**
   * Whether the catalog file was swapped or reopened on disk, requiring open views to be reopened.
   * False when applied in-place on the open writer thread, where `ViewQueue` updates open views
   * incrementally without dropping caches.
   */
  wasSwapped: boolean;
}

/** Builds a `CatchUpSyncUpdate` from the applied catch-up result and recorded tree changes. */
export function buildCatchUpUpdate(options: {
  affected: AffectedTreeFolders;
  result: CatchUpApplyResult;
  wasSwapped: boolean;
}): CatchUpSyncUpdate {
  const { affected, result, wasSwapped } = options;
  for (const { from } of result.renamedFolders) {
    affected.folders.add(parentIdOf(from));
  }
  return {
    folders: [...affected.folders],
    hasRemovedFolders: affected.hasRemovedFolders,
    kind: 'catchUp',
    onlyDetails: result.onlyDetails,
    renamedFolders: result.renamedFolders,
    tiles: [...affected.tiles],
    treeChanged: result.treeChanged,
    vacatedFolders: result.vacatedFolders,
    wasSwapped,
  };
}
