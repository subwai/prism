import type { CatchUpPageResult, RemovedEntityKind } from '@prism/catalog';
import type { Rating } from '@prism/shared';
import {
  type CatalogChangesResponse,
  type CatalogRemovedRow,
  CHANGE_FORMAT_VERSION,
} from '@prism/sync';

const REMOVED_KIND_TO_TABLE: Record<RemovedEntityKind, CatalogRemovedRow['table']> = {
  entry: 'entries',
  entry_adjustment: 'entry_adjustments',
  entry_tag: 'entry_tags',
  folder: 'folders',
  folder_rating: 'folder_ratings',
  indexed_folder: 'indexed_folders',
};

function intToNullableBool(value: number | null): boolean | null {
  if (value === null) {
    return null;
  }
  return value === 1;
}

/**
 * Converts a `@prism/catalog` `CatchUpPageResult` into the Host API wire `CatalogChangesResponse`
 * consumed by `apps/prism/main`'s `change-page-adapter.ts`.
 */
export function catchUpResultToWireResponse(options: {
  fromChangeNumber: number;
  latestChangeNumber?: number;
  minRetainedChangeNumber?: number;
  result: CatchUpPageResult;
}): CatalogChangesResponse {
  const { fromChangeNumber, result } = options;

  if (result.kind === 'requiresSnapshot') {
    return snapshotRequired(result, fromChangeNumber);
  }

  const { page } = result;
  return {
    catalogEpoch: page.epoch,
    entries: page.entries.map((entry) => entryToWire(entry)),
    ...(page.entryAdjustments === undefined
      ? {}
      : {
          entryAdjustments: page.entryAdjustments.map((row) => ({
            adjustmentsHash: row.adjustmentsHash,
            adjustmentsJson: row.adjustmentsJson,
            changeNumber: row.changeNumber,
            entry: row.entry,
            hasUnsupported: row.hasUnsupported === 1,
            readState: row.readState,
            sidecarInode: row.sidecarInode,
            sidecarModifiedMs: row.sidecarModifiedMs,
            sidecarName: row.sidecarName,
            sidecarSize: row.sidecarSize,
            source: row.source,
          })),
        }),
    entryTags: page.entryTags.map((row) => ({
      changeNumber: row.changeNumber,
      entry: row.entry,
      tag: row.tag,
    })),
    folderRatings: page.folderRatings.map((row) => ({
      changeNumber: row.changeNumber,
      path: row.path,
      ratedMs: row.ratedMs,
      rating: row.rating,
    })),
    folders: page.folders.map((folder) => ({
      changeNumber: folder.changeNumber,
      entry: folder.entry,
      folder: folder.folder,
      path: folder.path,
    })),
    formatVersion: CHANGE_FORMAT_VERSION,
    fromChangeNumber,
    hasMore: page.hasMore,
    indexedFolders: page.indexedFolders.map((row) => ({
      changeNumber: row.changeNumber,
      directoryId: row.directoryId,
    })),
    latestChangeNumber: options.latestChangeNumber ?? page.toChangeNumber,
    librarySummary: page.librarySummary
      ? {
          changeNumber: page.librarySummary.changeNumber,
          covers: page.librarySummary.covers,
          hasEntries: intToNullableBool(page.librarySummary.hasEntries),
          hasSubfolders: intToNullableBool(page.librarySummary.hasSubfolders),
        }
      : null,
    ...(options.minRetainedChangeNumber === undefined
      ? {}
      : { minRetainedChangeNumber: options.minRetainedChangeNumber }),
    nextCursor: page.nextCursor,
    removed: page.removedRows.map((row) => ({
      changeNumber: row.changeNumber,
      removedMs: row.removedAt,
      rowId: row.entityKey,
      table: REMOVED_KIND_TO_TABLE[row.entityKind],
    })),
    requiresSnapshot: false,
    toChangeNumber: page.toChangeNumber,
    totalEntries: page.totalEntries,
  };
}

/** Tells the device to download the whole catalog, as the log no longer goes back far enough. */
function snapshotRequired(
  result: Extract<CatchUpPageResult, { kind: 'requiresSnapshot' }>,
  fromChangeNumber: number,
): CatalogChangesResponse {
  return {
    catalogEpoch: result.epoch,
    entries: [],
    folderRatings: [],
    folders: [],
    formatVersion: CHANGE_FORMAT_VERSION,
    fromChangeNumber,
    hasMore: false,
    latestChangeNumber: result.currentChangeNumber,
    minRetainedChangeNumber: result.minRetainedChangeNumber,
    removed: [],
    requiresSnapshot: true,
    requiresSnapshotReason: result.reason,
    toChangeNumber: result.currentChangeNumber,
  };
}

type ChangedEntry = Extract<CatchUpPageResult, { kind: 'page' }>['page']['entries'][number];

function entryToWire(entry: ChangedEntry): CatalogChangesResponse['entries'][number] {
  return {
    accessedMs: entry.accessedMs,
    ...(entry.adjustmentsHash === undefined ? {} : { adjustmentsHash: entry.adjustmentsHash }),
    approvalPercent: entry.approvalPercent,
    camera: entry.camera,
    changeNumber: entry.changeNumber,
    covers: entry.covers,
    createdMs: entry.createdMs,
    detailsOnly: entry.detailsOnly === 1,
    entry: entry.entry,
    exif: entry.exif,
    exifRead: entry.exifRead,
    hasEntries: intToNullableBool(entry.hasEntries),
    hasSubfolders: intToNullableBool(entry.hasSubfolders),
    inode: entry.inode,
    kind: entry.kind,
    lens: entry.lens,
    likeCount: entry.likeCount,
    modifiedMs: entry.modifiedMs,
    name: entry.name,
    parent: entry.parent,
    rating: entry.rating as Rating | null,
    size: entry.size,
    tags: [],
    takenMs: entry.takenMs,
    viewCount: entry.viewCount,
  };
}
