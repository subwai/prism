import type { HostPhotoBackend } from '#photos/host-config';
import { buildCatalogFileInfo } from '#photos/host-worker/catalog-file-info';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { HostSyncClient } from '#photos/host-worker/sync-client';
import type { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import type { HostViews } from '#photos/host-worker/views';
import { requireEntryId, requireFolderIds, requireScreenContents } from '#photos/validate';
import type {
  FileInfoGroup,
  FolderChange,
  FolderState,
  PhotoEntry,
  PrismTrash,
  Rating,
  ReadError,
  ScreenContents,
  SerializedTreeListing,
  ThumbnailResult,
  ThumbnailStillImage,
  TrashChoices,
  TrashCounts,
  TrashDestination,
  TrashFileList,
  TrashLocation,
  TrashPlan,
  TrashRunSummary,
  TrashUndoSummary,
  ViewFacets,
  ViewSpec,
  ViewState,
} from '@prism/shared';

/** Message returned when a user attempts a write operation against a Phase 1 read-only host. */
export const READ_ONLY_HOST_ERROR =
  'This host is read-only. Editing through Prism Host is coming in a later update.';

const HOST_ORIGINAL_ERROR = 'Host library originals are streamed directly from Prism Host.';
const HOST_THUMBNAIL_STORE_ERROR = 'Host libraries receive thumbnails from Prism Host.';

/** Dependencies wired into `HostWorkerBackend`. */
export interface HostWorkerBackendOptions {
  catalogStore: HostCatalogStore;
  syncClient: HostSyncClient;
  thumbnails: HostThumbnailStreamer;
  views: HostViews;
}

/**
 * Implements `PhotoBackend` (plus `resolveEntryNumber`) for a library served by a paired Prism
 * Host. Every read answers directly from the local standalone per-host catalog and local 5 GB
 * thumbnail cache with zero network waits; Phase 1 write methods reject cleanly as read-only.
 */
export class HostWorkerBackend implements HostPhotoBackend {
  readonly #catalogStore: HostCatalogStore;
  readonly #views: HostViews;
  readonly #syncClient: HostSyncClient;
  readonly #thumbnails: HostThumbnailStreamer;
  readonly #readOnlyMessage = READ_ONLY_HOST_ERROR;

  constructor(options: HostWorkerBackendOptions) {
    this.#catalogStore = options.catalogStore;
    this.#views = options.views;
    this.#syncClient = options.syncClient;
    this.#thumbnails = options.thumbnails;
  }

  #rejectReadOnly<Result>(): Promise<Result> {
    return Promise.reject(new Error(this.#readOnlyMessage));
  }

  #rejectHostOriginal<Result>(): Promise<Result> {
    return Promise.reject(
      new Error(this.#catalogStore ? HOST_ORIGINAL_ERROR : HOST_ORIGINAL_ERROR),
    );
  }

  /** Resolves a library-relative entry ID to the host's numeric entry ID for `media:` streaming. */
  resolveEntryNumber(entryId: string): Promise<number | null> {
    requireEntryId(entryId);
    return this.#catalogStore.withCatalog((catalog) => catalog.call('entryNumber', entryId));
  }

  cachedThumbnail(entryId: string): Promise<string | null> {
    requireEntryId(entryId);
    return this.#thumbnails.findCachedThumbnail(entryId);
  }

  storeThumbnail(_stillImage: ThumbnailStillImage): Promise<ThumbnailResult> {
    return Promise.reject(
      new Error(this.#thumbnails ? HOST_THUMBNAIL_STORE_ERROR : HOST_THUMBNAIL_STORE_ERROR),
    );
  }

  convertedOriginal(_entryId: string): Promise<{ data: Uint8Array; type: string }> {
    return this.#rejectHostOriginal();
  }

  reportScreenContents(contents: ScreenContents): Promise<void> {
    requireScreenContents(contents);
    this.#thumbnails.updateScreen(contents);
    return Promise.resolve();
  }

  closeView(viewId: string): Promise<void> {
    return this.#views.close(viewId);
  }

  async getFolderState(directoryId: string): Promise<FolderState> {
    requireEntryId(directoryId);
    return await this.#catalogStore.withCatalog(async (catalog) => {
      const read = await catalog.call('isIndexed', directoryId);
      if (directoryId === '.') {
        return { error: null, missing: false, read };
      }
      const entry = await catalog.call('entryAt', directoryId);
      return { error: null, missing: entry?.kind !== 'directory', read };
    });
  }

  getEntry(entryId: string): Promise<PhotoEntry | null> {
    requireEntryId(entryId);
    return this.#catalogStore.withCatalog((catalog) => catalog.call('entryAt', entryId));
  }

  listSubfolders(parentIds: string[]): Promise<SerializedTreeListing> {
    requireFolderIds(parentIds);
    return this.#catalogStore.withCatalog((catalog) => catalog.call('listSubfolders', parentIds));
  }

  listFoldersById(folderIds: string[]): Promise<SerializedTreeListing> {
    requireFolderIds(folderIds);
    return this.#catalogStore.withCatalog((catalog) => catalog.call('listFoldersById', folderIds));
  }

  listWholeTree(): Promise<string> {
    return this.#catalogStore.withCatalog((catalog) => catalog.listWholeTree());
  }

  openView(spec: ViewSpec): Promise<ViewState> {
    return this.#views.open(spec);
  }

  original(_entryId: string): Promise<string> {
    return this.#rejectHostOriginal();
  }

  rate(_entryId: string, _rating: Rating | null): Promise<PhotoEntry> {
    return this.#rejectReadOnly();
  }

  async readFileInfo(entryId: string): Promise<FileInfoGroup[]> {
    requireEntryId(entryId);
    const entry = await this.getEntry(entryId);
    if (!entry) {
      throw new Error('Entry not found in the host catalog.');
    }
    return buildCatalogFileInfo(entry);
  }

  readEveryFolder(): Promise<void> {
    this.#syncClient.refresh();
    return Promise.resolve();
  }

  forgetDetails(): Promise<void> {
    return this.#rejectReadOnly();
  }

  refresh(): void {
    this.#thumbnails.reset();
    this.#syncClient.refresh();
  }

  rename(_entryId: string, _name: string): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    return this.#rejectReadOnly();
  }

  resolve(_entryId: string): Promise<string> {
    return this.#rejectHostOriginal();
  }

  viewErrors(viewId: string): Promise<ReadError[]> {
    return Promise.resolve(this.#views.errors(viewId));
  }

  viewFacets(viewId: string): Promise<ViewFacets> {
    return this.#views.facets(viewId);
  }

  viewIndexOf(viewId: string, version: number, entryId: string): Promise<number | null> {
    return this.#views.indexOf(viewId, version, entryId);
  }

  viewRows(
    viewId: string,
    version: number,
    start: number,
    count: number,
  ): Promise<PhotoEntry[] | null> {
    return this.#views.rows(viewId, version, start, count);
  }

  viewTrashFiles(
    _viewId: string,
    _version: number,
    _choices: TrashChoices,
  ): Promise<TrashFileList | null> {
    return this.#rejectReadOnly();
  }

  viewTrashPlan(
    _viewId: string,
    _version: number,
    _choices: TrashChoices,
  ): Promise<TrashPlan | null> {
    return this.#rejectReadOnly();
  }

  getTrashLocation(): Promise<TrashLocation> {
    return this.#rejectReadOnly();
  }

  trashView(
    _viewId: string,
    _version: number,
    _choices: TrashChoices,
    _destination: TrashDestination,
  ): Promise<TrashRunSummary> {
    return this.#rejectReadOnly();
  }

  undoTrash(_runId: string): Promise<TrashUndoSummary> {
    return this.#rejectReadOnly();
  }

  prismTrash(): Promise<PrismTrash | null> {
    return Promise.resolve(this.#catalogStore ? null : null);
  }

  prismTrashContents(_batchId: string): Promise<TrashCounts> {
    return this.#rejectReadOnly();
  }

  putBackTrashBatch(_batchId: string): Promise<TrashUndoSummary> {
    return this.#rejectReadOnly();
  }

  deleteTrashBatch(_batchId: string): Promise<void> {
    return this.#rejectReadOnly();
  }

  emptyPrismTrash(): Promise<void> {
    return this.#rejectReadOnly();
  }

  async saveBeforeQuitting(): Promise<void> {
    this.#thumbnails.close();
    await this.#syncClient.close();
    await this.#catalogStore.saveBeforeQuitting();
  }
}
