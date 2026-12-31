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

/** Shared configuration for streaming catch-up pages against a local catalog position. */
export interface PageStreamOptions {
  batchSize: number;
  fetchPage: (request: CatchUpPageRequest) => Promise<CatchUpPageResult> | CatchUpPageResult;
  local: { changeNumber: number; epoch: string; minRetainedChangeNumber: number };
  minEntriesForRatio: number;
  snapshotRatio: number;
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

export function pageIsEmpty(page: CatchUpPage): boolean {
  return (
    page.folders.length === 0 &&
    page.entries.length === 0 &&
    page.entryTags.length === 0 &&
    (page.entryAdjustments?.length ?? 0) === 0 &&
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

export function toRequiresSnapshot({
  currentChangeNumber,
  epoch,
  minRetainedChangeNumber,
  reason,
}: Extract<CatchUpPageResult, { kind: 'requiresSnapshot' }>): RequiresSnapshotOutcome {
  return { currentChangeNumber, epoch, kind: 'requiresSnapshot', minRetainedChangeNumber, reason };
}

/**
 * Walks catch-up pages starting from `initialPages`, fetching subsequent pages until exhausted,
 * `onPage` requests a stop, or the structural-change snapshot threshold is exceeded.
 */
async function walkCatchUpPages(
  stream: PageStreamOptions,
  initialPages: readonly CatchUpPage[],
  onPage: (page: CatchUpPage) => { stop?: boolean; structuralRows: number },
): Promise<{ kind: 'finished' | 'stopped' } | RequiresSnapshotOutcome> {
  const [firstPage] = initialPages;
  if (!firstPage) {
    throw new Error('Expected at least one catch-up page.');
  }
  const maxStructural =
    firstPage.totalEntries >= stream.minEntriesForRatio
      ? Math.floor(firstPage.totalEntries * stream.snapshotRatio)
      : Number.POSITIVE_INFINITY;

  let index = 0;
  let currentPage = firstPage;
  for (;;) {
    const { stop, structuralRows } = onPage(currentPage);
    if (structuralRows > maxStructural) {
      return {
        currentChangeNumber: currentPage.toChangeNumber,
        epoch: currentPage.epoch,
        kind: 'requiresSnapshot',
        minRetainedChangeNumber: stream.local.minRetainedChangeNumber,
        reason: 'tooManyChanges',
      };
    }
    if (!currentPage.hasMore || !currentPage.nextCursor) {
      return { kind: 'finished' };
    }
    if (stop) {
      return { kind: 'stopped' };
    }

    index += 1;
    const prefetched = initialPages[index];
    if (prefetched) {
      currentPage = prefetched;
      continue;
    }

    const nextResult = await stream.fetchPage({
      cursor: currentPage.nextCursor,
      expectedEpoch: stream.local.epoch,
      limit: stream.batchSize,
      sinceChangeNumber: stream.local.changeNumber,
      upToChangeNumber: firstPage.toChangeNumber,
    });
    if (nextResult.kind === 'requiresSnapshot') {
      return toRequiresSnapshot(nextResult);
    }
    currentPage = nextResult.page;
  }
}

/** Fetches up to `maxInPlacePages` pages to decide whether catch-up fits in-place or swaps. */
export async function fetchInPlaceWindow(
  stream: PageStreamOptions,
  firstPage: CatchUpPage,
  maxInPlacePages: number,
): Promise<InitialWindowOutcome> {
  const pages: CatchUpPage[] = [];
  let structuralRows = 0;
  const result = await walkCatchUpPages(stream, [firstPage], (page) => {
    pages.push(page);
    structuralRows += structuralRowCount(page);
    return { stop: pages.length >= maxInPlacePages, structuralRows };
  });
  if (result.kind === 'requiresSnapshot') {
    return result;
  }
  return { kind: result.kind === 'finished' ? 'readyInPlace' : 'needsFileSwap', pages };
}

/** Streams catch-up pages starting from `initialPages`, aborting if a snapshot becomes required. */
export async function streamCatchUpPages(
  stream: PageStreamOptions,
  params: {
    db: CatalogDatabase;
    initialPages: readonly CatchUpPage[];
    library: number;
    onBatchCommitted?: () => void;
  },
): Promise<StreamOutcome> {
  const progress = startCatchUpProgress(stream.local.epoch, stream.local.changeNumber);
  const result = await walkCatchUpPages(stream, params.initialPages, (page) => {
    applyCatchUpPage(params.db, params.library, page, progress, {
      batchSize: stream.batchSize,
      onBatchCommitted: params.onBatchCommitted,
    });
    return { structuralRows: progress.structuralRows };
  });
  return result.kind === 'requiresSnapshot' ? result : { kind: 'done', progress };
}
