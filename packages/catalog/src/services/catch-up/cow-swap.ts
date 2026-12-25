import { catalogDatabase } from '#database/catalog-database';
import { checkpointWal } from '#database/open-database';
import {
  checkpointIndexFile,
  inspectIndexFile,
  openIndexToWrite,
  prepareIndexForSwap,
} from '#database/photo-index/open';
import type { CatalogMeta } from '#repositories/catalog-meta';
import { firstLibrary } from '#repositories/libraries';
import { finishCatchUp } from '#services/catch-up/apply-changes';
import {
  type CatchUpPageRequest,
  fetchInPlaceWindow,
  pageIsEmpty,
  type RequiresSnapshotOutcome,
  streamCatchUpPages,
  toRequiresSnapshot,
} from '#services/catch-up/page-stream';
import {
  CATCH_UP_PAGE_SIZE,
  CATCH_UP_SNAPSHOT_RATIO,
  type CatchUpApplyResult,
  type CatchUpPage,
  type CatchUpPageResult,
  DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
} from '#services/catch-up/types';
import { deleteSqliteFiles, deleteSqliteSidecars } from '@prism/shared/sqlite';
import { randomUUID } from 'node:crypto';
import { copyFile, constants as fsConstants, rename } from 'node:fs/promises';
import path from 'node:path';

export type { CatchUpPageRequest } from '#services/catch-up/page-stream';

/** Options for applying paged host catch-up to a standalone catalog file on disk. */
export interface ApplyCatchUpToFileOptions {
  targetFile: string;
  library?: number;
  /** Local `CatalogMeta` already read from an open reader, avoiding a sync file open. */
  localMeta?: CatalogMeta;
  fetchPage: (request: CatchUpPageRequest) => Promise<CatchUpPageResult> | CatchUpPageResult;
  /**
   * When provided, catch-ups within `maxInPlacePages` (default 2) apply through this callback
   * (e.g. `CatalogWriter.applyCatchUpPages`) instead of cloning and swapping the file on disk.
   */
  applyInPlace?: (pages: CatchUpPage[]) => Promise<CatchUpApplyResult> | CatchUpApplyResult;
  maxInPlacePages?: number;
  batchSize?: number;
  snapshotRatio?: number;
  minEntriesForRatio?: number;
  /** `'auto'` (default) uses APFS/reflink CoW clone when supported; `'never'` forces batched WAL. */
  cloneMode?: 'auto' | 'always' | 'never';
  beforeClone?: () => Promise<void> | void;
  beforeSwap?: () => Promise<void> | void;
}

/** Result of a catch-up attempt. */
export type ApplyCatchUpToFileResult =
  | { kind: 'upToDate'; epoch: string; changeNumber: number }
  | {
      kind: 'applied';
      strategy: 'inPlace' | 'cowClone' | 'batchedWal';
      result: CatchUpApplyResult;
    }
  | RequiresSnapshotOutcome;

/** Default page budget for in-place catch-up (2 × 4,096 rows). */
const DEFAULT_MAX_IN_PLACE_PAGES = 2;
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

async function applyPagesToFile(params: {
  batchSize: number;
  beforeClone?: () => Promise<void> | void;
  beforeSwap?: () => Promise<void> | void;
  cloneMode: 'auto' | 'always' | 'never';
  fetchPage: ApplyCatchUpToFileOptions['fetchPage'];
  initialPages: readonly CatchUpPage[];
  meta: CatalogMeta;
  minEntriesForRatio: number;
  requestedLibrary?: number;
  snapshotRatio: number;
  targetFile: string;
}): Promise<ApplyCatchUpToFileResult> {
  const {
    batchSize,
    beforeClone,
    beforeSwap,
    cloneMode,
    fetchPage,
    initialPages,
    meta,
    minEntriesForRatio,
    requestedLibrary,
    snapshotRatio,
    targetFile,
  } = params;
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
      initialPages,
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

/** Streams and applies host catch-up pages in-place (for small passes) or via CoW file swap. */
export async function applyCatchUpToFile(
  options: ApplyCatchUpToFileOptions,
): Promise<ApplyCatchUpToFileResult> {
  const {
    applyInPlace,
    batchSize = CATCH_UP_PAGE_SIZE,
    beforeClone,
    beforeSwap,
    cloneMode = 'auto',
    fetchPage,
    library: requestedLibrary,
    localMeta,
    maxInPlacePages = DEFAULT_MAX_IN_PLACE_PAGES,
    minEntriesForRatio = DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO,
    snapshotRatio = CATCH_UP_SNAPSHOT_RATIO,
    targetFile,
  } = options;

  const meta = localMeta ?? inspectIndexFile(targetFile).meta;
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

  let initialPages: CatchUpPage[] = [firstPage];
  if (applyInPlace && maxInPlacePages > 0) {
    const window = await fetchInPlaceWindow({
      batchSize,
      fetchPage,
      firstPage,
      local: meta,
      maxInPlacePages,
      minEntriesForRatio,
      snapshotRatio,
    });
    if (window.kind === 'requiresSnapshot') {
      return window;
    }
    if (window.kind === 'readyInPlace') {
      return { kind: 'applied', result: await applyInPlace(window.pages), strategy: 'inPlace' };
    }
    initialPages = window.pages;
  }

  return await applyPagesToFile({
    batchSize,
    beforeClone,
    beforeSwap,
    cloneMode,
    fetchPage,
    initialPages,
    meta,
    minEntriesForRatio,
    requestedLibrary,
    snapshotRatio,
    targetFile,
  });
}
