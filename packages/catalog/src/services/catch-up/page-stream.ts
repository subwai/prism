import type { CatalogDatabase } from '#database/catalog-database';
import { applyCatchUpPage, startCatchUpProgress } from '#services/catch-up/apply-changes';
import type {
  CatchUpCursor,
  CatchUpPage,
  CatchUpPageResult,
  CatchUpProgress,
  SnapshotRequiredReason,
} from '#services/catch-up/types';

/** Request passed to `fetchPage` for each 4096-row page during catch-up. */
export interface CatchUpPageRequest {
  sinceChangeNumber: number;
  expectedEpoch: string;
  upToChangeNumber?: number;
  cursor?: CatchUpCursor;
  limit: number;
}

/** Snapshot-required outcome shared by in-place and file-swap catch-up paths. */
export interface RequiresSnapshotOutcome {
  kind: 'requiresSnapshot';
  reason: SnapshotRequiredReason;
  epoch: string;
  currentChangeNumber: number;
  minRetainedChangeNumber: number;
}

/** Result of fetching the bounded initial page window to decide in-place vs file swap. */
export type InitialWindowOutcome =
  | { kind: 'readyInPlace'; pages: CatchUpPage[] }
  | { kind: 'needsFileSwap'; pages: CatchUpPage[] }
  | RequiresSnapshotOutcome;

/** Result of streaming all pages of a catch-up pass into a database. */
export type StreamOutcome = { kind: 'done'; progress: CatchUpProgress } | RequiresSnapshotOutcome;

type PageFetcher = (request: CatchUpPageRequest) => Promise<CatchUpPageResult> | CatchUpPageResult;

interface LocalPosition {
  changeNumber: number;
  epoch: string;
  minRetainedChangeNumber: number;
}

export function pageIsEmpty(page: CatchUpPage): boolean {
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

export function toRequiresSnapshot(
  response: Extract<CatchUpPageResult, { kind: 'requiresSnapshot' }>,
): RequiresSnapshotOutcome {
  const { currentChangeNumber, epoch, minRetainedChangeNumber, reason } = response;
  return { currentChangeNumber, epoch, kind: 'requiresSnapshot', minRetainedChangeNumber, reason };
}

function tooManyChanges(
  page: CatchUpPage,
  minRetainedChangeNumber: number,
): RequiresSnapshotOutcome {
  return {
    currentChangeNumber: page.toChangeNumber,
    epoch: page.epoch,
    kind: 'requiresSnapshot',
    minRetainedChangeNumber,
    reason: 'tooManyChanges',
  };
}

/** Fetches up to `maxInPlacePages` pages to decide whether catch-up fits in-place or swaps. */
export async function fetchInPlaceWindow(params: {
  batchSize: number;
  fetchPage: PageFetcher;
  firstPage: CatchUpPage;
  local: LocalPosition;
  maxInPlacePages: number;
  minEntriesForRatio: number;
  snapshotRatio: number;
}): Promise<InitialWindowOutcome> {
  const { batchSize, fetchPage, firstPage, local, maxInPlacePages } = params;
  const maxStructural = Math.floor(firstPage.totalEntries * params.snapshotRatio);
  const checkThreshold = firstPage.totalEntries >= params.minEntriesForRatio;
  const pages: CatchUpPage[] = [firstPage];
  let structuralRows = structuralRowCount(firstPage);
  let currentPage = firstPage;

  for (;;) {
    if (checkThreshold && structuralRows > maxStructural) {
      return tooManyChanges(currentPage, local.minRetainedChangeNumber);
    }
    if (!currentPage.hasMore || !currentPage.nextCursor) {
      return { kind: 'readyInPlace', pages };
    }
    if (pages.length >= maxInPlacePages) {
      return { kind: 'needsFileSwap', pages };
    }
    const nextResult = await fetchPage({
      cursor: currentPage.nextCursor,
      expectedEpoch: local.epoch,
      limit: batchSize,
      sinceChangeNumber: local.changeNumber,
      upToChangeNumber: firstPage.toChangeNumber,
    });
    if (nextResult.kind === 'requiresSnapshot') {
      return toRequiresSnapshot(nextResult);
    }
    currentPage = nextResult.page;
    pages.push(currentPage);
    structuralRows += structuralRowCount(currentPage);
  }
}

/** Streams catch-up pages starting from `initialPages`, aborting if a snapshot becomes required. */
export async function streamCatchUpPages(params: {
  batchSize: number;
  db: CatalogDatabase;
  fetchPage: PageFetcher;
  initialPages: readonly CatchUpPage[];
  library: number;
  local: LocalPosition;
  minEntriesForRatio: number;
  onBatchCommitted?: () => void;
  snapshotRatio: number;
}): Promise<StreamOutcome> {
  const { batchSize, db, fetchPage, initialPages, library, local, onBatchCommitted } = params;
  const [firstPage] = initialPages;
  if (!firstPage) {
    throw new Error('Expected at least one catch-up page.');
  }
  const progress = startCatchUpProgress(local.epoch, local.changeNumber);
  const maxStructural = Math.floor(firstPage.totalEntries * params.snapshotRatio);
  const checkThreshold = firstPage.totalEntries >= params.minEntriesForRatio;

  let index = 0;
  let currentPage = firstPage;
  for (;;) {
    applyCatchUpPage(db, library, currentPage, progress, { batchSize, onBatchCommitted });

    if (checkThreshold && progress.structuralRows > maxStructural) {
      return tooManyChanges(currentPage, local.minRetainedChangeNumber);
    }
    if (!currentPage.hasMore || !currentPage.nextCursor) {
      return { kind: 'done', progress };
    }

    index += 1;
    const prefetched = initialPages[index];
    if (prefetched) {
      currentPage = prefetched;
      continue;
    }

    const nextResult = await fetchPage({
      cursor: currentPage.nextCursor,
      expectedEpoch: local.epoch,
      limit: batchSize,
      sinceChangeNumber: local.changeNumber,
      upToChangeNumber: firstPage.toChangeNumber,
    });
    if (nextResult.kind === 'requiresSnapshot') {
      return toRequiresSnapshot(nextResult);
    }
    currentPage = nextResult.page;
  }
}
