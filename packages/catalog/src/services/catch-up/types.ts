import type { SyncEntryRow } from '#repositories/entries/sync-entries';
import type { SyncEntryAdjustmentRow } from '#repositories/entry-adjustments';
import type { SyncEntryTagRow } from '#repositories/entry-tags';
import type { SyncFolderRatingRow } from '#repositories/folder-ratings';
import type { SyncFolderRow } from '#repositories/folders';
import type { SyncIndexedFolderRow } from '#repositories/indexed-folders';
import type { SyncLibrarySummary } from '#repositories/libraries';
import type { SyncRemovedRow } from '#repositories/removed-rows';

/** Maximum rows per catch-up page and per client apply transaction. */
export const CATCH_UP_PAGE_SIZE = 4096;

/**
 * Maximum share of structural (non-details-only) entry changes before recommending a fresh
 * snapshot instead of incremental catch-up.
 */
export const CATCH_UP_SNAPSHOT_RATIO = 0.1;

/**
 * Minimum library entry count before the 10% ratio triggers a snapshot recommendation, so tiny
 * libraries don't download full snapshots for a handful of changed photos.
 */
export const DEFAULT_MIN_ENTRIES_FOR_SNAPSHOT_RATIO = 100;

/** Keyset resume cursor across the ordered sections of a host catch-up feed. */
export type CatchUpCursor =
  | { section: 'folders'; changeNumber: number; folder: number }
  | { section: 'entries'; changeNumber: number; entry: number }
  | { section: 'entryTags'; changeNumber: number; entry: number; tag: string }
  | { section: 'entryAdjustments'; changeNumber: number; entry: number }
  | { section: 'folderRatings'; changeNumber: number; path: string }
  | { section: 'indexedFolders'; changeNumber: number; directoryId: string }
  | { section: 'removedRows'; changeNumber: number; id: number };

/** One bounded page (up to 4096 rows) of synced changes read from a host catalog. */
export interface CatchUpPage {
  epoch: string;
  schemaVersion: number;
  /** Upper-bound change number frozen for this catch-up pass. */
  toChangeNumber: number;
  /** Total entries currently in the host's library on the first page (`0` on continuation pages). */
  totalEntries: number;
  /** Updated library root tile, included on the first page when changed. */
  librarySummary: SyncLibrarySummary | null;
  folders: SyncFolderRow[];
  entries: SyncEntryRow[];
  entryTags: SyncEntryTagRow[];
  entryAdjustments?: SyncEntryAdjustmentRow[];
  folderRatings: SyncFolderRatingRow[];
  indexedFolders: SyncIndexedFolderRow[];
  removedRows: SyncRemovedRow[];
  /** Cursor for the next page, or `null` when this page finishes the range up to `toChangeNumber`. */
  nextCursor: CatchUpCursor | null;
  hasMore: boolean;
}

/** Reason a client must take a fresh snapshot instead of incremental catch-up. */
export type SnapshotRequiredReason = 'epochChanged' | 'tombstonesPruned' | 'tooManyChanges';

/** Response from reading one host catch-up page. */
export type CatchUpPageResult =
  | {
      kind: 'requiresSnapshot';
      reason: 'epochChanged' | 'tombstonesPruned';
      epoch: string;
      currentChangeNumber: number;
      minRetainedChangeNumber: number;
      schemaVersion: number;
    }
  | {
      kind: 'page';
      page: CatchUpPage;
    };

/** Host-side recommendation on whether a client can catch up incrementally or should fetch a snapshot. */
export type CatchUpRecommendation =
  | {
      kind: 'catchUp';
      epoch: string;
      currentChangeNumber: number;
      totalEntries: number;
      structuralChanges: number;
    }
  | {
      kind: 'snapshot';
      reason: SnapshotRequiredReason;
      epoch: string;
      currentChangeNumber: number;
      minRetainedChangeNumber: number;
      totalEntries: number;
      structuralChanges?: number;
    };

/** Summary of a completed catch-up apply pass. */
export interface CatchUpApplyResult {
  appliedRows: number;
  structuralRows: number;
  onlyDetails: boolean;
  /**
   * Whether a photo already listed has other edits now, so its thumbnail is another one. It counts
   * as `onlyDetails` too, as no view lists or sorts photos by their edits.
   */
  editsChanged: boolean;
  treeChanged: boolean;
  /**
   * The folders that an entry or a subfolder left, by their paths before the catch-up: removed,
   * moved or renamed away. The catalog no longer says where those were, so a copy of them kept
   * elsewhere, such as pinned originals, is found through these.
   */
  vacatedFolders: string[];
  /** The folders whose path changed, from the old path to the new, in the order they changed. */
  renamedFolders: FolderRename[];
  toChangeNumber: number;
  epoch: string;
  batches: number;
}

/** A folder's path before and after a catch-up renamed or moved it. */
export interface FolderRename {
  from: string;
  to: string;
}

/** Running state accumulated across pages of one catch-up pass before `finishCatchUp`. */
export interface CatchUpProgress {
  appliedRows: number;
  structuralRows: number;
  onlyDetails: boolean;
  /** See `CatchUpApplyResult.editsChanged`. */
  editsChanged: boolean;
  treeChanged: boolean;
  /** See `CatchUpApplyResult.vacatedFolders`. */
  vacatedFolders: Set<string>;
  renamedFolders: FolderRename[];
  toChangeNumber: number;
  epoch: string;
  schemaVersion: number;
  batches: number;
}
