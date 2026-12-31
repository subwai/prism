// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

export { runCatalogThread } from '#threads/run-catalog-thread';
export type { CatalogActivity } from '#threads/busy-change';
export { Catalog, type CatalogOptions } from '#threads/client';
export {
  type CatalogFiles,
  type CatalogStore,
  isReadOnly,
  type OutboxFile,
  type OutboxState,
  STANDALONE_ROOT,
  type StandaloneCatalogFiles,
} from '#database/connections';
export { outboxFileBeside } from '#database/outbox/open';
export type { SettledAdd, UnfiledAdd } from '#repositories/outbox/adds';
export type { OutboxNote } from '#repositories/outbox/notes';
export type { SetAsideNote } from '#repositories/outbox/set-aside-notes';
export type { OutboxSummary } from '#services/outbox/note-results';
export type { AddedFile, NoteSigner, OutboxEdit } from '#services/outbox/write-notes';
export { knownIndexMigrations, type MigrationCheck } from '#database/migrate';
export type { CatalogMeta } from '#repositories/catalog-meta';
export type { UnreadableFile, UnreadPhoto } from '#repositories/entries/details';
export type { SyncEntryRow } from '#repositories/entries/sync-entries';
export {
  type AdjustmentsReadState,
  type AdjustmentsSource,
  entryAdjustmentsByNumber,
  type EntryAdjustmentsRow,
  type ParsedAdjustmentsWrite,
  type SidecarMetadata,
  type SyncEntryAdjustmentRow,
  type UnreadAdjustments,
} from '#repositories/entry-adjustments';
export type { SyncEntryTagRow } from '#repositories/entry-tags';
export type { SyncFolderRatingRow } from '#repositories/folder-ratings';
export type { SyncFolderRow } from '#repositories/folders';
export type {
  FolderTimes,
  LastFolderRead,
  SyncIndexedFolderRow,
} from '#repositories/indexed-folders';
export type { CatalogEntry, NumberedCatalogEntry } from '#repositories/entries/entries';
export {
  type CatalogSidecar,
  countCatalogFilesInside,
  type EntryWithSidecar,
  findCatalogEntriesByNumbers,
  findCatalogEntryByNumber,
  findCatalogEntryInFolder,
  findCatalogFilesOfSize,
  findCatalogSidecarInFolder,
  listCatalogEntriesAfter,
  listCatalogEntriesInFolder,
  type MediaEntriesPage,
  readMediaEntriesPage,
} from '#repositories/entries/lookup-entries';
export { nameFold, nameKey, parentKey } from '#repositories/queries/codes';
export type { FullReads, SyncLibrarySummary } from '#repositories/libraries';
export type { Scope } from '#repositories/queries/scope';
export {
  type RemovedEntityKind,
  type SyncRemovedRow,
  TOMBSTONE_RETENTION_MS,
} from '#repositories/removed-rows';
export {
  type CatalogAPI,
  type CatalogEvent,
  type CatalogThreadRole,
  openHost,
} from '#threads/host';
export {
  type CatalogLookup,
  closeCatalogLookup,
  INDEX_FILE_NAME,
  type IndexFileInspection,
  type InspectedCatalogMeta,
  inspectIndexFile,
  openCatalogLookup,
  type PreparedHostCatalog,
  prepareHostCatalog,
  prepareIndex,
} from '#database/photo-index/open';
export { prepareRatings, RATINGS_FILE_NAME } from '#database/ratings/open';
export type { CatchUpApplyResult, FolderRename } from '#services/catch-up/types';
export {
  type ApplyCatchUpToFileOptions,
  type ApplyCatchUpToFileResult,
  applyCatchUpToFile,
  type CatchUpPageRequest,
} from '#services/catch-up/cow-swap';
export type { PruneRemovedRowsResult } from '#services/catch-up/prune-tombstones';
export type { ReadChangesOptions } from '#services/catch-up/read-changes';
export type { RecommendCatchUpOptions } from '#services/catch-up/recommend';
export {
  CATCH_UP_PAGE_SIZE,
  CATCH_UP_SNAPSHOT_RATIO,
  type CatchUpCursor,
  type CatchUpPage,
  type CatchUpPageResult,
  type CatchUpRecommendation,
  type SnapshotRequiredReason,
} from '#services/catch-up/types';
export type { PhotoFile, ReadDetails } from '#services/details/reusable-details';
export { HandOverSource } from '#services/hand-over/hand-over-source';
export { HandOverTarget } from '#services/hand-over/hand-over-target';
export type { FileToHandOver, HandOverExportPage } from '#services/hand-over/export-pages';
export type { CatalogHandOverState } from '#services/hand-over/hand-over-state';
export type { HandOverPageToKeep, KeptPage } from '#services/hand-over/keep-pages';
export { NOTHING_ADOPTED } from '#threads/hand-over-writer';
export type { AdoptedPhoto } from '#services/writes/write-result';
export {
  type BuildSnapshotOptions,
  buildSnapshotFromFile,
  DEFAULT_SNAPSHOT_COMPRESSION_LEVEL,
  type SnapshotMetadata,
} from '#services/snapshots/build-snapshot';
export {
  restoreSnapshot,
  type RestoredSnapshotMetadata,
  type RestoreSnapshotOptions,
  type RestoreSnapshotResult,
} from '#services/snapshots/restore-snapshot';
export type { ViewFile } from '#services/views/view-files';
export type { ViewFileRange, ViewVersion } from '#services/views/catalog-views';
export type { CatalogWrite } from '#services/writes/write-catalog';
