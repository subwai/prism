import type { CatalogMeta } from '#repositories/catalog-meta';
import type { CatalogEntry, NumberedCatalogEntry } from '#repositories/entries/entries';
import type { StoredSummary } from '#repositories/entries/folder-summaries';
import type { EntryAdjustmentsRow } from '#repositories/entry-adjustments';
import type { FullReads } from '#repositories/libraries';
import type { ReadChangesOptions } from '#services/catch-up/read-changes';
import type { RecommendCatchUpOptions } from '#services/catch-up/recommend';
import type { CatchUpPageResult, CatchUpRecommendation } from '#services/catch-up/types';
import type { ViewFileRange, ViewOrder, ViewVersion } from '#services/views/catalog-views';
import type { BusyChange } from '#threads/busy-change';
import type {
  PhotoEntry,
  SerializedTreeListing,
  TrashChoices,
  TrashFileList,
  TrashPlan,
  ViewFacets,
  ViewSpec,
} from '@prism/shared';

/** What the catalog's reader answers. */
export interface CatalogReaderAPI {
  /** Current sync metadata (`epoch`, `changeNumber`, `minRetainedChangeNumber`, `schemaVersion`). */
  catalogMeta: () => CatalogMeta | null;
  /** Reads a bounded 4096-row page of synced changes since a client's change number. */
  readChangesSince: (options: ReadChangesOptions) => CatchUpPageResult;
  /** Checks whether a client should catch up incrementally or take a fresh snapshot. */
  recommendCatchUp: (options: RecommendCatchUpOptions) => CatchUpRecommendation;
  /** The entry at `entryId`, with its rating, or `null` if the catalog has none. */
  entryAt: (entryId: string) => PhotoEntry | null;
  /** The numeric ID of the entry at `entryId`, or `null` if the catalog has none. */
  entryNumber: (entryId: string) => number | null;
  /** Stored Lightroom adjustments for the entry at `entryId`, or `null` if none exists. */
  entryAdjustmentsAt: (entryId: string) => EntryAdjustmentsRow | null;
  /** Stored Lightroom adjustments for the entry numbered `entry`, or `null` if none exists. */
  entryAdjustmentsByNumber: (entry: number) => EntryAdjustmentsRow | null;
  /** Whether the catalog has read `directoryId` to the end. */
  isIndexed: (directoryId: string) => boolean;
  /** The walks that read every folder of the library in full; see `FullReads`. */
  fullReads: () => FullReads;
  /** The folders directly inside each of `directoryIds`, in turn, by name. */
  subfolderIds: (directoryIds: string[]) => string[];
  /** The tile of the folder `directoryId`, its covers by number; `null` if there is none. */
  tile: (directoryId: string) => StoredSummary | null;
  /** The folders inside each of `parentIds`; see `SerializedTreeListing`. */
  listSubfolders: (parentIds: string[]) => SerializedTreeListing;
  /** The folders at `folderIds`, as their tiles changed; see `SerializedTreeListing`. */
  listFoldersById: (folderIds: string[]) => SerializedTreeListing;
  /** Every folder of the library, as the text of a `SerializedTreeListing`, if kept ready-made. */
  storedTreeListing: () => string | null;
  /** Filters a serialized whole-tree listing built on the writer for locked hidden folders. */
  filterTreeListingText: (text: string) => string;
  /** Sets which folders are excluded from window-facing reads while hidden folders are locked. */
  setExcludedFolders: (folders: string[]) => Promise<void>;
  catalogEntriesAt: (ids: string[]) => CatalogEntry[];
  /** What the catalog knows of the entries at `ids`, including their numeric entry IDs. */
  numberedEntriesAt: (ids: string[]) => NumberedCatalogEntry[];
  /** The folders holding photos or videos changed after `changeNumber`, as catch-up stamps them. */
  foldersWithMediaChangedSince: (changeNumber: number) => string[];
  /** What the catalog holds directly inside `directoryId`, including their numeric entry IDs. */
  numberedEntriesIn: (directoryId: string) => NumberedCatalogEntry[];
  openView: (viewId: string, spec: ViewSpec) => Promise<ViewVersion>;
  /** Makes a view again now if the catalog changed under it, as a read of it ends. */
  refreshView: (viewId: string) => Promise<ViewVersion | null>;
  viewRows: (viewId: string, version: number, start: number, count: number) => PhotoEntry[] | null;
  viewIndexOf: (viewId: string, version: number, entryId: string) => number | null;
  /** Entries of a view as their files were listed, with folders' covers. */
  viewFiles: (viewId: string, start: number, end: number, limit: number) => ViewFileRange | null;
  /** Facets: what the view's scope (its folders) holds of each filter value, with counts. */
  viewFacets: (viewId: string) => Promise<ViewFacets | null>;
  /** What moving the view's entries to the Trash would move. */
  viewTrashPlan: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashPlan | null>;
  /** Every entry that plan would move, one by one. */
  viewTrashFiles: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashFileList | null>;
  closeView: (viewId: string) => void;
  /** Hears that the writer committed a write, which views may have to show. */
  changed: (onlyDetails: boolean, unread: number | undefined) => void;
}

/** The methods the reader answers, which the catalog's client sends it rather than the writer. */
export const READER_METHODS: ReadonlySet<string> = new Set<keyof CatalogReaderAPI>([
  'catalogEntriesAt',
  'catalogMeta',
  'changed',
  'closeView',
  'entryAdjustmentsAt',
  'entryAdjustmentsByNumber',
  'entryAt',
  'entryNumber',
  'filterTreeListingText',
  'foldersWithMediaChangedSince',
  'fullReads',
  'isIndexed',
  'listFoldersById',
  'listSubfolders',
  'numberedEntriesAt',
  'numberedEntriesIn',
  'openView',
  'readChangesSince',
  'recommendCatchUp',
  'refreshView',
  'setExcludedFolders',
  'storedTreeListing',
  'subfolderIds',
  'tile',
  'viewFacets',
  'viewFiles',
  'viewIndexOf',
  'viewRows',
  'viewTrashFiles',
  'viewTrashPlan',
]);

/**
 * What the reader says unasked: a view has a new version, or the views' orders changed, which
 * the writer's details queue follows.
 */
export type ReaderEvent =
  | { kind: 'view'; view: ViewVersion & { viewId: string } }
  | { kind: 'orders'; orders: ViewOrder[] }
  | BusyChange;
