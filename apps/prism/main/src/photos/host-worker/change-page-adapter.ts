import {
  type CatchUpCursor,
  type CatchUpPage,
  type CatchUpPageRequest,
  type CatchUpPageResult,
  nameFold,
  nameKey,
  parentKey,
  type RemovedEntityKind,
  type SyncEntryAdjustmentRow,
  type SyncEntryRow,
  type SyncEntryTagRow,
  type SyncFolderRatingRow,
  type SyncFolderRow,
  type SyncIndexedFolderRow,
  type SyncLibrarySummary,
  type SyncRemovedRow,
} from '@prism/catalog';
import type {
  CatalogCatchUpCursor,
  CatalogChangesRequest,
  CatalogChangesResponse,
  CatalogEntryChange,
  CatalogFolderChange,
  CatalogFolderRatingChange,
  CatalogRemovedRow,
} from '@prism/sync';
import path from 'node:path';

/** Folders affected by a catch-up pass, used to refresh the renderer's sidebar tree. */
export interface AffectedTreeFolders {
  /** Parent folders whose list of direct subfolders changed. */
  folders: Set<string>;
  /**
   * True when any folder tombstone was received: tombstones carry numeric folder IDs rather than
   * parent paths, so the renderer rereads the whole sidebar tree to remove nested deleted folders.
   */
  hasRemovedFolders: boolean;
  /** Folders whose tile summary or covers changed. */
  tiles: Set<string>;
}

const REMOVED_TABLE_TO_KIND: Record<CatalogRemovedRow['table'], RemovedEntityKind> = {
  entries: 'entry',
  entry_adjustments: 'entry_adjustment',
  entry_tags: 'entry_tag',
  folder_ratings: 'folder_rating',
  folders: 'folder',
  indexed_folders: 'indexed_folder',
};

function toSyncCursor(cursor: CatchUpCursor | undefined): CatalogCatchUpCursor | undefined {
  return cursor;
}

/** Builds a `@prism/sync` `CatalogChangesRequest` from `@prism/catalog`'s `CatchUpPageRequest`. */
export function buildCatalogChangesRequest(request: CatchUpPageRequest): CatalogChangesRequest {
  return {
    catalogEpoch: request.expectedEpoch,
    ...(request.cursor === undefined ? {} : { cursor: toSyncCursor(request.cursor) }),
    limit: request.limit,
    sinceChangeNumber: request.sinceChangeNumber,
    ...(request.upToChangeNumber === undefined
      ? {}
      : { upToChangeNumber: request.upToChangeNumber }),
  };
}

function toSyncFolderRow(row: CatalogFolderChange): SyncFolderRow {
  return {
    changeNumber: row.changeNumber,
    entry: row.entry,
    folder: row.folder,
    key: parentKey(row.path),
    path: row.path,
  };
}

function nullableBoolToInt(value: boolean | null): number | null {
  if (value === null) {
    return null;
  }
  return value ? 1 : 0;
}

function toSyncEntryRow(row: CatalogEntryChange): SyncEntryRow {
  return {
    accessedMs: row.accessedMs,
    adjustmentsHash: row.adjustmentsHash ?? null,
    approvalPercent: row.approvalPercent,
    camera: row.camera,
    changeNumber: row.changeNumber,
    covers: row.covers,
    createdMs: row.createdMs,
    detailsOnly: row.detailsOnly ? 1 : 0,
    entry: row.entry,
    exif: row.exif,
    exifRead: row.exifRead,
    grp: row.kind === 0 ? 0 : 1,
    hasEntries: nullableBoolToInt(row.hasEntries),
    hasSubfolders: nullableBoolToInt(row.hasSubfolders),
    inode: row.inode ?? null,
    kind: row.kind,
    lens: row.lens,
    likeCount: row.likeCount,
    modifiedMs: row.modifiedMs,
    name: row.name,
    nameFold: nameFold(row.name),
    nameKey: nameKey(row.name),
    parent: row.parent,
    rating: row.rating,
    size: row.size,
    takenMs: row.takenMs,
    viewCount: row.viewCount,
  };
}

function toSyncEntryTags(response: CatalogChangesResponse): SyncEntryTagRow[] {
  if (response.entryTags) {
    return response.entryTags.map((row) => ({
      changeNumber: row.changeNumber,
      entry: row.entry,
      tag: row.tag,
    }));
  }
  const derived: SyncEntryTagRow[] = [];
  for (const entry of response.entries) {
    for (const tag of entry.tags) {
      derived.push({ changeNumber: entry.changeNumber, entry: entry.entry, tag });
    }
  }
  return derived;
}

function toSyncEntryAdjustments(response: CatalogChangesResponse): SyncEntryAdjustmentRow[] {
  return (response.entryAdjustments ?? []).map((row) => ({
    adjustmentsHash: row.adjustmentsHash,
    adjustmentsJson: row.adjustmentsJson,
    changeNumber: row.changeNumber,
    entry: row.entry,
    hasUnsupported: row.hasUnsupported ? 1 : 0,
    readState: row.readState,
    sidecarInode: row.sidecarInode,
    sidecarModifiedMs: row.sidecarModifiedMs,
    sidecarName: row.sidecarName,
    sidecarSize: row.sidecarSize,
    source: row.source,
  }));
}

function splitFolderRatings(rows: readonly CatalogFolderRatingChange[]): {
  ratings: SyncFolderRatingRow[];
  removals: SyncRemovedRow[];
} {
  const ratings: SyncFolderRatingRow[] = [];
  const removals: SyncRemovedRow[] = [];
  let syntheticId = 1;
  for (const row of rows) {
    if (row.rating === null) {
      removals.push({
        changeNumber: row.changeNumber,
        entityKey: row.path,
        entityKind: 'folder_rating',
        id: syntheticId,
        removedAt: row.ratedMs ?? 0,
      });
      syntheticId += 1;
    } else {
      ratings.push({
        changeNumber: row.changeNumber,
        path: row.path,
        ratedMs: row.ratedMs ?? 0,
        rating: row.rating,
      });
    }
  }
  return { ratings, removals };
}

function toSyncRemovedRows(
  rows: readonly CatalogRemovedRow[],
  extraRemovals: readonly SyncRemovedRow[],
): SyncRemovedRow[] {
  const mapped: SyncRemovedRow[] = rows.map((row, index) => ({
    changeNumber: row.changeNumber,
    entityKey: row.rowId,
    entityKind: REMOVED_TABLE_TO_KIND[row.table],
    id: index + 1,
    removedAt: row.removedMs,
  }));
  return [...mapped, ...extraRemovals];
}

function toSyncIndexedFolders(response: CatalogChangesResponse): SyncIndexedFolderRow[] {
  return (response.indexedFolders ?? []).map((row) => ({
    changeNumber: row.changeNumber,
    directoryId: row.directoryId,
  }));
}

function toSyncLibrarySummary(response: CatalogChangesResponse): SyncLibrarySummary | null {
  const summary = response.librarySummary;
  if (!summary) {
    return null;
  }
  return {
    changeNumber: summary.changeNumber,
    covers: summary.covers,
    hasEntries: nullableBoolToInt(summary.hasEntries),
    hasSubfolders: nullableBoolToInt(summary.hasSubfolders),
  };
}

function parentFolderOf(folderPath: string): string {
  if (folderPath === '.') {
    return '.';
  }
  const parent = path.posix.dirname(folderPath);
  return parent === '' ? '.' : parent;
}

/** Records folder paths touched by `response` so the renderer tree updates only what changed. */
export function recordAffectedFolders(
  response: CatalogChangesResponse,
  affected: AffectedTreeFolders,
): void {
  for (const folder of response.folders) {
    affected.folders.add(parentFolderOf(folder.path));
    affected.tiles.add(folder.path);
  }
  for (const rating of response.folderRatings) {
    affected.tiles.add(rating.path);
  }
  for (const indexed of response.indexedFolders ?? []) {
    affected.tiles.add(indexed.directoryId);
  }
  if (response.librarySummary) {
    affected.tiles.add('.');
  }
  if (response.removed.some((row) => row.table === 'folders')) {
    affected.hasRemovedFolders = true;
  }
}

/**
 * Converts a Host API `CatalogChangesResponse` into `@prism/catalog`'s `CatchUpPageResult`,
 * computing deterministic SQLite collation keys (`nameKey`, `nameFold`, `parentKey`) locally.
 */
export function toCatchUpPageResult(
  response: CatalogChangesResponse,
  expectedEpoch: string,
): CatchUpPageResult {
  if (response.requiresSnapshot) {
    const reason =
      response.requiresSnapshotReason ??
      (response.catalogEpoch === expectedEpoch ? 'tombstonesPruned' : 'epochChanged');
    return {
      currentChangeNumber: response.latestChangeNumber,
      epoch: response.catalogEpoch,
      kind: 'requiresSnapshot',
      minRetainedChangeNumber: response.minRetainedChangeNumber ?? 0,
      reason,
      schemaVersion: response.formatVersion,
    };
  }

  const { ratings, removals: ratingRemovals } = splitFolderRatings(response.folderRatings);
  const page: CatchUpPage = {
    entries: response.entries.map(toSyncEntryRow),
    entryAdjustments: toSyncEntryAdjustments(response),
    entryTags: toSyncEntryTags(response),
    epoch: response.catalogEpoch,
    folderRatings: ratings,
    folders: response.folders.map(toSyncFolderRow),
    hasMore: response.hasMore,
    indexedFolders: toSyncIndexedFolders(response),
    librarySummary: toSyncLibrarySummary(response),
    nextCursor: response.nextCursor ?? null,
    removedRows: toSyncRemovedRows(response.removed, ratingRemovals),
    schemaVersion: response.formatVersion,
    toChangeNumber: response.toChangeNumber,
    totalEntries: response.totalEntries ?? response.entries.length,
  };
  return { kind: 'page', page };
}
