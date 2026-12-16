import type { HostPhotoBackend, PinnedCopy } from '#photos/host-config';
import { buildCatalogFileInfo } from '#photos/host-worker/catalog-file-info';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { HostEdits } from '#photos/host-worker/host-edits';
import { HOST_REFUSALS } from '#photos/host-worker/host-refusals';
import type { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import type { HostSyncClient } from '#photos/host-worker/sync-client';
import type { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import type { HostViews } from '#photos/host-worker/views';
import {
  requireBoolean,
  requireEntryId,
  requireFilePaths,
  requireFolderIds,
  requireOpIds,
  requireScreenContents,
} from '#photos/validate';
import type { ConvertedPhoto } from '@prism/media';
import type {
  AddFilesResult,
  FileInfoGroup,
  FolderChange,
  FolderState,
  PhotoEntry,
  PrismTrash,
  Rating,
  ReadError,
  ScreenContents,
  SerializedTreeListing,
  SetAsideEdit,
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

/** Dependencies wired into `HostWorkerBackend`. */
export interface HostWorkerBackendOptions {
  catalogStore: HostCatalogStore;
  edits: HostEdits;
  /** The library's name, which the Trash confirmation names Prism's Trash by. */
  libraryName: string;
  pinned: PinnedOriginals;
  syncClient: HostSyncClient;
  thumbnails: HostThumbnailStreamer;
  views: HostViews;
}

/**
 * Implements `PhotoBackend` (plus `resolveEntryNumber` and `addFiles`) for a library served by a
 * paired Prism Host. Every read answers directly from the local standalone per-host catalog and
 * local 5 GB thumbnail cache with zero network waits. Edits go into the outbox as notes, which
 * the primary host applies; see `HostEdits`.
 */
export class HostWorkerBackend implements HostPhotoBackend {
  readonly #catalogStore: HostCatalogStore;
  readonly #views: HostViews;
  readonly #syncClient: HostSyncClient;
  readonly #thumbnails: HostThumbnailStreamer;
  readonly #edits: HostEdits;
  readonly #libraryName: string;
  readonly #pinned: PinnedOriginals;
  readonly #refusals = HOST_REFUSALS;
  // The host's Trash can't be browsed from here yet, so the window offers none.
  readonly #prismTrash: PrismTrash | null = null;

  constructor(options: HostWorkerBackendOptions) {
    this.#catalogStore = options.catalogStore;
    this.#views = options.views;
    this.#syncClient = options.syncClient;
    this.#thumbnails = options.thumbnails;
    this.#edits = options.edits;
    this.#libraryName = options.libraryName;
    this.#pinned = options.pinned;
  }

  /** Adds the photos and videos at `sourcePaths` on this Mac into the folder `folderId`. */
  addFiles(folderId: string, sourcePaths: string[]): Promise<AddFilesResult> {
    requireEntryId(folderId);
    requireFilePaths(sourcePaths);
    return this.#edits.addFiles(folderId, sourcePaths);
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
    return Promise.reject(new Error(this.#refusals.thumbnailStore));
  }

  /** A conversion of the pinned copy of the HEIF or TIFF photo `entryId`, which main serves. */
  convertedOriginal(entryId: string): Promise<ConvertedPhoto> {
    requireEntryId(entryId);
    return this.#pinned.copies.convertedCopy(entryId);
  }

  pinnedCopy(entryId: string): Promise<PinnedCopy | null> {
    requireEntryId(entryId);
    return this.#pinned.copies.copyOf(entryId);
  }

  setFolderPinned(folderId: string, isPinned: boolean): Promise<string[]> {
    requireEntryId(folderId);
    requireBoolean(isPinned);
    return this.#pinned.setFolderPinned(folderId, isPinned);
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
    return Promise.reject(new Error(this.#refusals.original));
  }

  rate(entryId: string, rating: Rating | null): Promise<PhotoEntry> {
    return this.#edits.rate(entryId, rating);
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
    return Promise.reject(new Error(this.#refusals.details));
  }

  refresh(): void {
    this.#thumbnails.reset();
    this.#syncClient.refresh();
  }

  rename(entryId: string, name: string): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    return this.#edits.rename(entryId, name);
  }

  resolve(_entryId: string): Promise<string> {
    return Promise.reject(new Error(this.#refusals.original));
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
    viewId: string,
    version: number,
    choices: TrashChoices,
  ): Promise<TrashFileList | null> {
    return this.#views.trashFiles(viewId, version, choices);
  }

  viewTrashPlan(viewId: string, version: number, choices: TrashChoices): Promise<TrashPlan | null> {
    return this.#views.trashPlan(viewId, version, choices);
  }

  /** A host keeps Prism's Trash inside its library, so every run goes there. */
  getTrashLocation(): Promise<TrashLocation> {
    return Promise.resolve({ destination: 'prism', share: this.#libraryName });
  }

  trashView(
    viewId: string,
    version: number,
    choices: TrashChoices,
    destination: TrashDestination,
  ): Promise<TrashRunSummary> {
    if (destination !== 'prism') {
      return Promise.reject(new Error('A host moves entries only to Prism’s Trash.'));
    }
    return this.#edits.trashView(viewId, version, choices);
  }

  undoTrash(_runId: string): Promise<TrashUndoSummary> {
    return Promise.reject(new Error(this.#refusals.trash));
  }

  prismTrash(): Promise<PrismTrash | null> {
    return Promise.resolve(this.#prismTrash);
  }

  prismTrashContents(_batchId: string): Promise<TrashCounts> {
    return Promise.reject(new Error(this.#refusals.trash));
  }

  putBackTrashBatch(_batchId: string): Promise<TrashUndoSummary> {
    return Promise.reject(new Error(this.#refusals.trash));
  }

  deleteTrashBatch(_batchId: string): Promise<void> {
    return Promise.reject(new Error(this.#refusals.deletes));
  }

  emptyPrismTrash(): Promise<void> {
    return Promise.reject(new Error(this.#refusals.deletes));
  }

  setAsideEdits(): Promise<SetAsideEdit[]> {
    return this.#edits.setAsideEdits();
  }

  dismissSetAsideEdits(opIds: string[]): Promise<void> {
    requireOpIds(opIds);
    return this.#edits.dismissSetAsideEdits(opIds);
  }

  async saveBeforeQuitting(): Promise<void> {
    this.#thumbnails.close();
    await this.#pinned.close();
    await this.#syncClient.close();
    await this.#catalogStore.saveBeforeQuitting();
  }
}
