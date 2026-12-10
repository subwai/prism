import { type CatalogDatabase, transaction } from '#database/catalog-database';
import {
  CATALOG_SYNC_SCHEMA_VERSION,
  setCatalogMetaSyncState,
  setSuppressTriggers,
} from '#repositories/catalog-meta';
import {
  deleteSyncedEntry,
  hasEntryNumber,
  type SyncEntryRow,
  upsertSyncedEntry,
} from '#repositories/entries/sync-entries';
import {
  deleteSyncedEntryTag,
  deleteTagsOfEntry,
  type SyncEntryTagRow,
  upsertSyncedEntryTag,
} from '#repositories/entry-tags';
import {
  deleteSyncedFolderRating,
  type SyncFolderRatingRow,
  upsertSyncedFolderRating,
} from '#repositories/folder-ratings';
import { deleteSyncedFolder, type SyncFolderRow, upsertSyncedFolder } from '#repositories/folders';
import {
  deleteSyncedIndexedFolder,
  type SyncIndexedFolderRow,
  upsertSyncedIndexedFolder,
} from '#repositories/indexed-folders';
import { type SyncLibrarySummary, upsertSyncedLibrarySummary } from '#repositories/libraries';
import { KIND_CODES } from '#repositories/queries/codes';
import type { SyncRemovedRow } from '#repositories/removed-rows';
import { deleteStoredTreeListing } from '#repositories/tree-listings';
import { CATCH_UP_PAGE_SIZE, type CatchUpPage } from '#services/catch-up/types';
import { storeTreeListing } from '#services/tree/tree-listing';

type CatchUpOperation =
  | { kind: 'folder'; row: SyncFolderRow }
  | { kind: 'entry'; row: SyncEntryRow }
  | { kind: 'entryTag'; row: SyncEntryTagRow }
  | { kind: 'folderRating'; row: SyncFolderRatingRow }
  | { kind: 'indexedFolder'; row: SyncIndexedFolderRow }
  | { kind: 'removedRow'; row: SyncRemovedRow }
  | { kind: 'librarySummary'; summary: SyncLibrarySummary };

/** Summary of a completed catch-up apply pass. */
export interface CatchUpApplyResult {
  appliedRows: number;
  structuralRows: number;
  onlyDetails: boolean;
  treeChanged: boolean;
  toChangeNumber: number;
  epoch: string;
  batches: number;
}

/** Running state accumulated across pages of one catch-up pass before `finishCatchUp`. */
export interface CatchUpProgress {
  appliedRows: number;
  structuralRows: number;
  onlyDetails: boolean;
  treeChanged: boolean;
  toChangeNumber: number;
  epoch: string;
  schemaVersion: number;
  batches: number;
}

/** Creates an empty `CatchUpProgress` record for the start of a catch-up pass. */
export function startCatchUpProgress(epoch: string, changeNumber: number): CatchUpProgress {
  return {
    appliedRows: 0,
    batches: 0,
    epoch,
    onlyDetails: true,
    schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
    structuralRows: 0,
    toChangeNumber: changeNumber,
    treeChanged: false,
  };
}

function operationsOf(page: CatchUpPage): CatchUpOperation[] {
  const ops: CatchUpOperation[] = [
    ...page.folders.map((row): CatchUpOperation => ({ kind: 'folder', row })),
    ...page.entries.map((row): CatchUpOperation => ({ kind: 'entry', row })),
    ...page.entryTags.map((row): CatchUpOperation => ({ kind: 'entryTag', row })),
    ...page.folderRatings.map((row): CatchUpOperation => ({ kind: 'folderRating', row })),
    ...page.indexedFolders.map((row): CatchUpOperation => ({ kind: 'indexedFolder', row })),
    ...page.removedRows.map((row): CatchUpOperation => ({ kind: 'removedRow', row })),
  ];
  if (page.librarySummary) {
    ops.push({ kind: 'librarySummary', summary: page.librarySummary });
  }
  return ops;
}

function applyRemovedRow(
  db: CatalogDatabase,
  library: number,
  row: SyncRemovedRow,
  progress: CatchUpProgress,
): void {
  switch (row.entityKind) {
    case 'entry': {
      const entry = Number(row.entityKey);
      if (!Number.isNaN(entry)) {
        deleteSyncedEntry(db, entry, row.changeNumber);
        // `entries_deleted` trigger is suppressed, so clean up orphaned tags explicitly.
        if (!hasEntryNumber(db, entry)) {
          deleteTagsOfEntry(db, entry);
        }
      }
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'folder': {
      const folder = Number(row.entityKey);
      if (!Number.isNaN(folder)) {
        deleteSyncedFolder(db, folder, row.changeNumber);
      }
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'entry_tag': {
      const [entry, tag] = JSON.parse(row.entityKey) as [number, string];
      deleteSyncedEntryTag(db, library, entry, tag, row.changeNumber);
      break;
    }
    case 'folder_rating': {
      deleteSyncedFolderRating(db, library, row.entityKey, row.changeNumber);
      progress.onlyDetails = false;
      break;
    }
    case 'indexed_folder': {
      deleteSyncedIndexedFolder(db, library, row.entityKey, row.changeNumber);
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    default: {
      row.entityKind satisfies never;
    }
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
      upsertSyncedFolder(db, library, op.row);
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'entry': {
      const existed = hasEntryNumber(db, op.row.entry);
      upsertSyncedEntry(db, library, op.row);
      if (op.row.detailsOnly === 0 || !existed) {
        progress.structuralRows += 1;
        progress.onlyDetails = false;
      }
      if (op.row.kind === KIND_CODES.directory) {
        progress.treeChanged = true;
      }
      break;
    }
    case 'entryTag': {
      upsertSyncedEntryTag(db, library, op.row);
      break;
    }
    case 'folderRating': {
      upsertSyncedFolderRating(db, library, op.row);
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
 * Finalizes a catch-up pass: advances `catalog_meta` to the host's change number and rebuilds
 * `tree_listings` once at the end if any tree-affecting rows changed.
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
      storeTreeListing(db, library);
    }
  });
  return {
    appliedRows: progress.appliedRows,
    batches: progress.batches,
    epoch: progress.epoch,
    onlyDetails: progress.onlyDetails,
    structuralRows: progress.structuralRows,
    toChangeNumber: progress.toChangeNumber,
    treeChanged: progress.treeChanged,
  };
}

/**
 * Applies a sequence of `CatchUpPage`s to `db` in 4096-row transactions with triggers suppressed,
 * updating `catalog_meta` and rebuilding `tree_listings` once at the end.
 */
export function applyCatchUpPages(
  db: CatalogDatabase,
  library: number,
  pages: Iterable<CatchUpPage>,
  options: { batchSize?: number; onBatchCommitted?: () => void } = {},
): CatchUpApplyResult {
  const progress = startCatchUpProgress('', 0);
  for (const page of pages) {
    applyCatchUpPage(db, library, page, progress, options);
  }
  return finishCatchUp(db, library, progress);
}
