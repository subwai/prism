import { type CatalogDatabase, transaction } from '#database/catalog-database';
import {
  CATALOG_SYNC_SCHEMA_VERSION,
  readCatalogMeta,
  setCatalogMetaSyncState,
  setSuppressTriggers,
} from '#repositories/catalog-meta';
import {
  syncedEntryBefore,
  type SyncedEntryBefore,
  type SyncEntryRow,
  upsertSyncedEntry,
} from '#repositories/entries/sync-entries';
import {
  type SyncEntryAdjustmentRow,
  upsertSyncedEntryAdjustment,
} from '#repositories/entry-adjustments';
import { type SyncEntryTagRow, upsertSyncedEntryTag } from '#repositories/entry-tags';
import { replaceFolderRating, type SyncFolderRatingRow } from '#repositories/folder-ratings';
import { pathOfFolder, type SyncFolderRow, upsertSyncedFolder } from '#repositories/folders';
import {
  type SyncIndexedFolderRow,
  upsertSyncedIndexedFolder,
} from '#repositories/indexed-folders';
import { type SyncLibrarySummary, upsertSyncedLibrarySummary } from '#repositories/libraries';
import { KIND_CODES } from '#repositories/queries/codes';
import type { SyncRemovedRow } from '#repositories/removed-rows';
import { deleteStoredTreeListing } from '#repositories/tree-listings';
import { applyRemovedRow } from '#services/catch-up/apply-removed-row';
import {
  CATCH_UP_PAGE_SIZE,
  type CatchUpApplyResult,
  type CatchUpPage,
  type CatchUpProgress,
} from '#services/catch-up/types';
import { parentIdOf } from '@prism/shared';

type CatchUpOperation =
  | { kind: 'folder'; row: SyncFolderRow }
  | { kind: 'entry'; row: SyncEntryRow }
  | { kind: 'entryTag'; row: SyncEntryTagRow }
  | { kind: 'entryAdjustment'; row: SyncEntryAdjustmentRow }
  | { kind: 'folderRating'; row: SyncFolderRatingRow }
  | { kind: 'indexedFolder'; row: SyncIndexedFolderRow }
  | { kind: 'removedRow'; row: SyncRemovedRow }
  | { kind: 'librarySummary'; summary: SyncLibrarySummary };

/** Creates an empty `CatchUpProgress` record for the start of a catch-up pass. */
export function startCatchUpProgress(epoch: string, changeNumber: number): CatchUpProgress {
  return {
    appliedRows: 0,
    batches: 0,
    editsChanged: false,
    epoch,
    onlyDetails: true,
    renamedFolders: [],
    schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
    structuralRows: 0,
    toChangeNumber: changeNumber,
    treeChanged: false,
    vacatedFolders: new Set(),
  };
}

function operationsOf(page: CatchUpPage): CatchUpOperation[] {
  const ops: CatchUpOperation[] = [
    ...page.folders.map((row): CatchUpOperation => ({ kind: 'folder', row })),
    ...page.entries.map((row): CatchUpOperation => ({ kind: 'entry', row })),
    ...page.entryTags.map((row): CatchUpOperation => ({ kind: 'entryTag', row })),
    ...(page.entryAdjustments ?? []).map((row): CatchUpOperation => ({
      kind: 'entryAdjustment',
      row,
    })),
    ...page.folderRatings.map((row): CatchUpOperation => ({ kind: 'folderRating', row })),
    ...page.indexedFolders.map((row): CatchUpOperation => ({ kind: 'indexedFolder', row })),
    ...page.removedRows.map((row): CatchUpOperation => ({ kind: 'removedRow', row })),
  ];
  if (page.librarySummary) {
    ops.push({ kind: 'librarySummary', summary: page.librarySummary });
  }
  return ops;
}

/** Whether a catch-up row changes the file or folder itself, not only its EXIF details. */
function fileOrPlaceChanged(before: SyncedEntryBefore, next: SyncEntryRow): boolean {
  return (
    before.parent !== next.parent ||
    before.name !== next.name ||
    before.kind !== next.kind ||
    before.size !== next.size ||
    before.modifiedMs !== next.modifiedMs ||
    before.inode !== next.inode
  );
}

function applyEntry(
  db: CatalogDatabase,
  library: number,
  row: SyncEntryRow,
  progress: CatchUpProgress,
): void {
  const before = syncedEntryBefore(db, row.entry);
  if (before && before.parent !== row.parent) {
    const oldFolder = pathOfFolder(db, before.parent);
    if (oldFolder !== null) {
      progress.vacatedFolders.add(oldFolder);
    }
  }
  upsertSyncedEntry(db, library, row);
  // Check the local row too: a host file change followed by a separate details write before
  // this client caught up arrives stamped details-only, yet still changes the thumbnail key.
  if (!before || row.detailsOnly === 0 || fileOrPlaceChanged(before, row)) {
    progress.structuralRows += 1;
    progress.onlyDetails = false;
  }
  if (before && before.adjustmentsHash !== (row.adjustmentsHash ?? null)) {
    progress.editsChanged = true;
  }
  if (row.kind === KIND_CODES.directory) {
    progress.treeChanged = true;
  }
}

function applyOperation(
  db: CatalogDatabase,
  library: number,
  op: CatchUpOperation,
  progress: CatchUpProgress,
): void {
  switch (op.kind) {
    case 'folder': {
      const before = pathOfFolder(db, op.row.folder);
      if (before !== null && before !== op.row.path) {
        progress.vacatedFolders.add(parentIdOf(before));
        progress.renamedFolders.push({ from: before, to: op.row.path });
      }
      upsertSyncedFolder(db, library, op.row);
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'entry': {
      applyEntry(db, library, op.row, progress);
      break;
    }
    case 'entryTag': {
      upsertSyncedEntryTag(db, library, op.row);
      break;
    }
    case 'entryAdjustment': {
      upsertSyncedEntryAdjustment(db, library, op.row);
      break;
    }
    case 'folderRating': {
      replaceFolderRating(db, library, op.row);
      progress.onlyDetails = false;
      break;
    }
    case 'indexedFolder': {
      upsertSyncedIndexedFolder(db, library, op.row);
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'removedRow': {
      applyRemovedRow(db, library, op.row, progress);
      break;
    }
    case 'librarySummary': {
      upsertSyncedLibrarySummary(db, library, op.summary);
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    default: {
      op satisfies never;
    }
  }
  progress.appliedRows += 1;
}

/**
 * Applies one `CatchUpPage` into `db` in transactions of at most `batchSize` (default 4096) rows,
 * using the host's entry and folder IDs and suppressing local folder/tombstone triggers and tile
 * recomputation. Call `finishCatchUp` once the final page is applied.
 */
export function applyCatchUpPage(
  db: CatalogDatabase,
  library: number,
  page: CatchUpPage,
  progress: CatchUpProgress,
  options: { batchSize?: number; onBatchCommitted?: () => void } = {},
): void {
  const { batchSize = CATCH_UP_PAGE_SIZE, onBatchCommitted } = options;
  const ops = operationsOf(page);
  progress.epoch = page.epoch;
  progress.schemaVersion = page.schemaVersion;
  progress.toChangeNumber = Math.max(progress.toChangeNumber, page.toChangeNumber);

  for (let start = 0; start < ops.length; start += batchSize) {
    const chunk = ops.slice(start, start + batchSize);
    transaction(db, () => {
      setSuppressTriggers(db, true);
      try {
        for (const op of chunk) {
          applyOperation(db, library, op, progress);
        }
      } finally {
        setSuppressTriggers(db, false);
      }
    });
    progress.batches += 1;
    onBatchCommitted?.();
  }
}

/**
 * Finalizes a catch-up pass: advances `catalog_meta` to the host's change number and invalidates
 * `tree_listings` if any tree-affecting rows changed so `CatalogWriter` rebuilds it lazily once
 * writes go quiet.
 */
export function finishCatchUp(
  db: CatalogDatabase,
  library: number,
  progress: CatchUpProgress,
): CatchUpApplyResult {
  transaction(db, () => {
    setCatalogMetaSyncState(db, {
      changeNumber: progress.toChangeNumber,
      epoch: progress.epoch,
      schemaVersion: progress.schemaVersion,
    });
    if (progress.treeChanged) {
      deleteStoredTreeListing(db, library);
    }
  });
  return {
    appliedRows: progress.appliedRows,
    batches: progress.batches,
    editsChanged: progress.editsChanged,
    epoch: progress.epoch,
    onlyDetails: progress.onlyDetails,
    renamedFolders: progress.renamedFolders,
    structuralRows: progress.structuralRows,
    toChangeNumber: progress.toChangeNumber,
    treeChanged: progress.treeChanged,
    vacatedFolders: [...progress.vacatedFolders],
  };
}

/**
 * Applies a sequence of `CatchUpPage`s to `db` in 4096-row transactions with triggers suppressed,
 * updating `catalog_meta` and invalidating `tree_listings` if the tree changed.
 */
export function applyCatchUpPages(
  db: CatalogDatabase,
  library: number,
  pages: Iterable<CatchUpPage>,
  options: { batchSize?: number; onBatchCommitted?: () => void } = {},
): CatchUpApplyResult {
  const current = readCatalogMeta(db);
  const progress = startCatchUpProgress(current?.epoch ?? '', current?.changeNumber ?? 0);
  let sawPage = false;
  for (const page of pages) {
    sawPage = true;
    applyCatchUpPage(db, library, page, progress, options);
  }
  if (!sawPage) {
    return {
      appliedRows: 0,
      batches: 0,
      editsChanged: false,
      epoch: progress.epoch,
      onlyDetails: true,
      renamedFolders: [],
      structuralRows: 0,
      toChangeNumber: progress.toChangeNumber,
      treeChanged: false,
      vacatedFolders: [],
    };
  }
  return finishCatchUp(db, library, progress);
}
