import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import { checkpointWal } from '#database/open-database';
import {
  checkpointIndexFile,
  inspectIndexFile,
  openIndexToWrite,
  prepareIndexForSwap,
} from '#database/photo-index/open';
import { firstLibrary } from '#repositories/libraries';
import {
  applyCatchUpPage,
  finishCatchUp,
  startCatchUpProgress,
} from '#services/catch-up/apply-changes';
import {
  CATCH_UP_PAGE_SIZE,
  CATCH_UP_SNAPSHOT_RATIO,
  type CatchUpApplyResult,
  type CatchUpCursor,
  type CatchUpPage,
  type CatchUpPageResult,
  type CatchUpProgress,
  DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
  type SnapshotRequiredReason,
} from '#services/catch-up/types';
import { deleteSqliteFiles, deleteSqliteSidecars } from '@prism/shared/sqlite';
import { randomUUID } from 'node:crypto';
import { copyFile, constants as fsConstants, rename } from 'node:fs/promises';
import path from 'node:path';

/** Request passed to `fetchPage` for each 4096-row page during file-level catch-up. */
export interface CatchUpPageRequest {
  sinceChangeNumber: number;
  expectedEpoch: string;
  upToChangeNumber?: number;
  cursor?: CatchUpCursor;
  limit: number;
}

/** Options for applying paged host catch-up to a standalone catalog file on disk. */
export interface ApplyCatchUpToFileOptions {
  targetFile: string;
  library?: number;
  fetchPage: (request: CatchUpPageRequest) => Promise<CatchUpPageResult> | CatchUpPageResult;
  batchSize?: number;
  snapshotRatio?: number;
  minEntriesForRatio?: number;
  /** `'auto'` (default) uses APFS/reflink CoW clone when supported; `'never'` forces batched WAL. */
  cloneMode?: 'auto' | 'always' | 'never';
  beforeClone?: () => Promise<void> | void;
  beforeSwap?: () => Promise<void> | void;
}

/** Result of a file-level catch-up attempt. */
export type ApplyCatchUpToFileResult =
  | { kind: 'upToDate'; epoch: string; changeNumber: number }
  | { kind: 'applied'; strategy: 'cowClone' | 'batchedWal'; result: CatchUpApplyResult }
  | {
      kind: 'requiresSnapshot';
      reason: SnapshotRequiredReason;
      epoch: string;
      currentChangeNumber: number;
      minRetainedChangeNumber: number;
    };

/** Error codes indicating the filesystem or OS does not support copy-on-write cloning. */
const UNSUPPORTED_CLONE_CODES = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL']);

function isUnsupportedCloneError(error: unknown): boolean {
  const { code } = error as { code?: unknown };
  return typeof code === 'string' && UNSUPPORTED_CLONE_CODES.has(code);
}

/** Attempts a copy-on-write clone of `sourceFile` to `cloneFile`. Returns `false` if unsupported. */
async function tryCopyOnWriteClone(
  sourceFile: string,
  cloneFile: string,
  cloneMode: 'auto' | 'always' | 'never',
): Promise<boolean> {
  if (cloneMode === 'never' || (cloneMode === 'auto' && process.platform === 'win32')) {
    return false;
  }
  // On macOS, libuv maps `COPYFILE_FICLONE` to APFS `clonefile()` (whereas `COPYFILE_FICLONE_FORCE`
  // throws `ENOSYS`). On Linux, `COPYFILE_FICLONE_FORCE` ensures we never fall back to a slow full
  // byte copy on ext4.
  const flag =
    process.platform === 'darwin'
      ? fsConstants.COPYFILE_FICLONE
      : fsConstants.COPYFILE_FICLONE_FORCE;
  try {
    await copyFile(sourceFile, cloneFile, flag);
    return true;
  } catch (error) {
    if (isUnsupportedCloneError(error)) {
      return false;
    }
    throw error;
  }
}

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

type StreamOutcome =
  | { kind: 'done'; progress: CatchUpProgress }
  | Extract<ApplyCatchUpToFileResult, { kind: 'requiresSnapshot' }>;

/** Streams remaining catch-up pages one at a time, aborting if a snapshot becomes required. */
async function streamCatchUpPages(params: {
  batchSize: number;
  db: CatalogDatabase;
  fetchPage: ApplyCatchUpToFileOptions['fetchPage'];
  firstPage: CatchUpPage;
  library: number;
  local: { changeNumber: number; epoch: string; minRetainedChangeNumber: number };
  minEntriesForRatio: number;
  onBatchCommitted?: () => void;
  snapshotRatio: number;
}): Promise<StreamOutcome> {
  const { batchSize, db, fetchPage, firstPage, library, local, onBatchCommitted } = params;
  const progress = startCatchUpProgress(local.epoch, local.changeNumber);
  const maxStructural = Math.floor(firstPage.totalEntries * params.snapshotRatio);
  const checkThreshold = firstPage.totalEntries >= params.minEntriesForRatio;

  let currentPage = firstPage;
  for (;;) {
    applyCatchUpPage(db, library, currentPage, progress, { batchSize, onBatchCommitted });

    if (checkThreshold && progress.structuralRows > maxStructural) {
      return {
        currentChangeNumber: currentPage.toChangeNumber,
        epoch: currentPage.epoch,
        kind: 'requiresSnapshot',
        minRetainedChangeNumber: local.minRetainedChangeNumber,
        reason: 'tooManyChanges',
      };
    }
    if (!currentPage.hasMore || !currentPage.nextCursor) {
      return { kind: 'done', progress };
    }

    const nextResult = await fetchPage({
      cursor: currentPage.nextCursor,
      expectedEpoch: local.epoch,
      limit: batchSize,
      sinceChangeNumber: local.changeNumber,
      upToChangeNumber: firstPage.toChangeNumber,
    });
    if (nextResult.kind === 'requiresSnapshot') {
      return {
        currentChangeNumber: nextResult.currentChangeNumber,
        epoch: nextResult.epoch,
        kind: 'requiresSnapshot',
        minRetainedChangeNumber: nextResult.minRetainedChangeNumber,
        reason: nextResult.reason,
      };
    }
    currentPage = nextResult.page;
  }
}

async function openWorkTarget(
  targetFile: string,
  cloneFile: string,
  cloneMode: 'auto' | 'always' | 'never',
  beforeClone?: () => Promise<void> | void,
): Promise<{ cloned: boolean; strategy: 'cowClone' | 'batchedWal' }> {
  if (cloneMode === 'never') {
    return { cloned: false, strategy: 'batchedWal' };
  }
  await beforeClone?.();
  const checkpoint = checkpointIndexFile(targetFile, 'TRUNCATE');
  if (checkpoint.busy !== 0) {
    // An active reader held uncheckpointed WAL frames; cloning the main file without them would
    // lose committed in-place writes, so fall back to batched WAL writes on the target file.
    return { cloned: false, strategy: 'batchedWal' };
  }
  const cloned = await tryCopyOnWriteClone(targetFile, cloneFile, cloneMode);
  return { cloned, strategy: cloned ? 'cowClone' : 'batchedWal' };
}

function toRequiresSnapshot(
  response: Extract<CatchUpPageResult, { kind: 'requiresSnapshot' }>,
): Extract<ApplyCatchUpToFileResult, { kind: 'requiresSnapshot' }> {
  const { currentChangeNumber, epoch, minRetainedChangeNumber, reason } = response;
  return { currentChangeNumber, epoch, kind: 'requiresSnapshot', minRetainedChangeNumber, reason };
}

/** Streams and applies host catch-up pages onto a standalone catalog file on disk. */
export async function applyCatchUpToFile(
  options: ApplyCatchUpToFileOptions,
): Promise<ApplyCatchUpToFileResult> {
  const {
    batchSize = CATCH_UP_PAGE_SIZE,
    beforeClone,
    beforeSwap,
    cloneMode = 'auto',
    fetchPage,
    library: requestedLibrary,
    minEntriesForRatio = DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
    snapshotRatio = CATCH_UP_SNAPSHOT_RATIO,
    targetFile,
  } = options;

  const { meta } = inspectIndexFile(targetFile);
  if (!meta) {
    throw new Error('Target catalog is missing catalog_meta.');
  }
  const { changeNumber: localChangeNumber, epoch: localEpoch } = meta;

  const firstResult = await fetchPage({
    expectedEpoch: localEpoch,
    limit: batchSize,
    sinceChangeNumber: localChangeNumber,
  });
  if (firstResult.kind === 'requiresSnapshot') {
    return toRequiresSnapshot(firstResult);
  }

  const { page: firstPage } = firstResult;
  if (
    !firstPage.hasMore &&
    pageIsEmpty(firstPage) &&
    firstPage.toChangeNumber <= localChangeNumber
  ) {
    return { changeNumber: localChangeNumber, epoch: localEpoch, kind: 'upToDate' };
  }

  const cloneFile = path.join(
    path.dirname(targetFile),
    `.${path.basename(targetFile)}.${randomUUID()}.clone.db`,
  );
  const { cloned, strategy } = await openWorkTarget(targetFile, cloneFile, cloneMode, beforeClone);
  const database = openIndexToWrite(cloned ? cloneFile : targetFile);
  let closed = false;
  let swapped = false;
  const closeDatabase = () => {
    if (!closed) {
      closed = true;
      database.close();
    }
  };

  try {
    const db = catalogDatabase(database);
    const library = requestedLibrary ?? firstLibrary(db) ?? 1;
    const outcome = await streamCatchUpPages({
      batchSize,
      db,
      fetchPage,
      firstPage,
      library,
      local: meta,
      minEntriesForRatio,
      onBatchCommitted:
        strategy === 'batchedWal' ? () => ({ ...checkpointWal(database, 'PASSIVE') }) : undefined,
      snapshotRatio,
    });
    if (outcome.kind === 'requiresSnapshot') {
      return outcome;
    }

    const result = finishCatchUp(db, library, outcome.progress);
    if (strategy === 'batchedWal') {
      checkpointWal(database, 'TRUNCATE');
      closeDatabase();
      return { kind: 'applied', result, strategy };
    }

    closeDatabase();
    prepareIndexForSwap(cloneFile);
    await beforeSwap?.();
    deleteSqliteSidecars(targetFile);
    await rename(cloneFile, targetFile);
    swapped = true;
    return { kind: 'applied', result, strategy };
  } finally {
    closeDatabase();
    if (cloned && !swapped) {
      deleteSqliteFiles(cloneFile);
    }
  }
}
