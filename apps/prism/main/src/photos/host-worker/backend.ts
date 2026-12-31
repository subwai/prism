import { HiddenGuard } from '#photos/hidden-guard';
import type { HostPhotoBackend, OriginalPlace, PinnedCopy } from '#photos/host-config';
import {
  buildCatalogFileInfo,
  readCatalogAdjustments,
} from '#photos/host-worker/catalog-file-info';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { HostEdits } from '#photos/host-worker/host-edits';
import { HOST_REFUSALS, NO_HOST_PRISM_TRASH } from '#photos/host-worker/host-refusals';
import type { LibraryHosts } from '#photos/host-worker/library-hosts';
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
import type {
  AddFilesResult,
  AdjustmentsSummary,
  FileInfoGroup,
  FolderChange,
  FolderState,
  OriginalSize,
  OriginalToShow,
  PhotoEntry,
  Rating,
  ReadError,
  ScreenContents,
  SerializedTreeListing,
  SetAsideEdit,
  ThumbnailResult,
  ThumbnailStillImage,
  TrashChoices,
  TrashDestination,
  TrashFileList,
  TrashLocation,
  TrashPlan,
  TrashRunSummary,
  ViewFacets,
  ViewSpec,
  ViewState,
} from '@prism/shared';

export interface HostWorkerBackendOptions {
  catalogStore: HostCatalogStore;
  edits: HostEdits;
  hosts: Pick<LibraryHosts, 'close' | 'locate'>;
  /** The library's name, which the Trash confirmation names Prism's Trash by. */
  libraryName: string;
  onFolderRenamed?: (from: string, to: string) => void;
  pinned: PinnedOriginals;
  syncClient: HostSyncClient;
  thumbnails: HostThumbnailStreamer;
  views: HostViews;
}

/**
 * What a library served by a Prism Host answers the window. Reads come from this Mac's copy of the
 * catalog and its thumbnail cache, never the network; edits go into the outbox, see `HostEdits`.
 */
export class HostWorkerBackend implements HostPhotoBackend {
  readonly #catalogStore: HostCatalogStore;
  readonly #views: HostViews;
  readonly #syncClient: HostSyncClient;
  readonly #thumbnails: HostThumbnailStreamer;
  readonly #edits: HostEdits;
  readonly #hosts: HostWorkerBackendOptions['hosts'];
  readonly #libraryName: string;
  readonly #pinned: PinnedOriginals;
  readonly #hidden = new HiddenGuard();
  readonly #onFolderRenamed: ((from: string, to: string) => void) | undefined;
  readonly #refusals = HOST_REFUSALS;

  constructor(options: HostWorkerBackendOptions) {
    this.#catalogStore = options.catalogStore;
    this.#views = options.views;
    this.#syncClient = options.syncClient;
    this.#thumbnails = options.thumbnails;
    this.#edits = options.edits;
    this.#hosts = options.hosts;
    this.#libraryName = options.libraryName;
    this.#onFolderRenamed = options.onFolderRenamed;
    this.#pinned = options.pinned;
  }

  /** Adds the photos and videos at `sourcePaths` on this Mac into the folder `folderId`. */
  addFiles(folderId: string, sourcePaths: string[]): Promise<AddFilesResult> {
    requireEntryId(folderId);
    requireFilePaths(sourcePaths);
    this.#hidden.assertVisible(folderId);
    return this.#edits.addFiles(folderId, sourcePaths);
  }

  async locateOriginal(entryId: string): Promise<OriginalPlace | null> {
    requireEntryId(entryId);
    if (this.#hidden.isHidden(entryId)) {
      return null;
    }
    const entry = await this.#catalogStore.findEntry(entryId);
    return entry ? await this.#hosts.locate(entry) : null;
  }

  cachedThumbnail(entryId: string): Promise<string | null> {
    requireEntryId(entryId);
    return this.#hidden.isHidden(entryId)
      ? Promise.resolve(null)
      : this.#thumbnails.findCachedThumbnail(entryId);
  }

  storeThumbnail(_stillImage: ThumbnailStillImage): Promise<ThumbnailResult> {
    return Promise.reject(new Error(this.#refusals.thumbnailStore));
  }

  /** What the window shows for the pinned copy of `entryId`; main streams the rest from the host. */
  originalToShow(entryId: string, size: OriginalSize, isUnedited = false): Promise<OriginalToShow> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return this.#pinned.copies.originalToShow(entryId, size, isUnedited);
  }

  pinnedCopy(entryId: string): Promise<PinnedCopy | null> {
    requireEntryId(entryId);
    return this.#hidden.isHidden(entryId)
      ? Promise.resolve(null)
      : this.#pinned.copies.copyOf(entryId);
  }

  setFolderPinned(folderId: string, isPinned: boolean): Promise<string[]> {
    requireEntryId(folderId);
    requireBoolean(isPinned);
    this.#hidden.assertVisible(folderId);
    return this.#pinned.setFolderPinned(folderId, isPinned);
  }

  reportScreenContents(contents: ScreenContents): Promise<void> {
    requireScreenContents(contents);
    this.#thumbnails.updateScreen(this.#hidden.filterScreenContents(contents));
    return Promise.resolve();
  }

  closeView(viewId: string): Promise<void> {
    return this.#views.close(viewId);
  }
  async getFolderState(directoryId: string): Promise<FolderState> {
    requireEntryId(directoryId);
    if (this.#hidden.isHidden(directoryId)) {
      return { error: null, missing: true, read: true };
    }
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
    return this.#hidden.isHidden(entryId)
      ? Promise.resolve(null)
      : this.#catalogStore.withCatalog((catalog) => catalog.call('entryAt', entryId));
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
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return this.#edits.rate(entryId, rating);
  }
  async readFileInfo(entryId: string): Promise<FileInfoGroup[]> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    const entry = await this.getEntry(entryId);
    if (!entry) {
      throw new Error('Entry not found in the host catalog.');
    }
    return buildCatalogFileInfo(entry);
  }
  readAdjustments(entryId: string): Promise<AdjustmentsSummary | null> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return readCatalogAdjustments(this.#catalogStore, entryId);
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
  async rename(
    entryId: string,
    name: string,
  ): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    const result = await this.#edits.rename(entryId, name);
    if (result.entry.kind === 'directory' && result.entry.id !== entryId) {
      this.#onFolderRenamed?.(entryId, result.entry.id);
    }
    return result;
  }
  async setExcludedFolders(folders: string[]): Promise<void> {
    requireFolderIds(folders);
    const excluded = this.#hidden.setExcluded(folders);
    await this.#catalogStore.setExcludedFolders(excluded);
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
  readonly undoTrash = NO_HOST_PRISM_TRASH.undoTrash;
  readonly prismTrash = NO_HOST_PRISM_TRASH.prismTrash;
  readonly prismTrashContents = NO_HOST_PRISM_TRASH.prismTrashContents;
  readonly putBackTrashBatch = NO_HOST_PRISM_TRASH.putBackTrashBatch;
  readonly deleteTrashBatch = NO_HOST_PRISM_TRASH.deleteTrashBatch;
  readonly emptyPrismTrash = NO_HOST_PRISM_TRASH.emptyPrismTrash;
  setAsideEdits(): Promise<SetAsideEdit[]> {
    return this.#edits.setAsideEdits();
  }
  dismissSetAsideEdits(opIds: string[]): Promise<void> {
    requireOpIds(opIds);
    return this.#edits.dismissSetAsideEdits(opIds);
  }
  async saveBeforeQuitting(): Promise<void> {
    this.#thumbnails.close();
    this.#hosts.close();
    await this.#pinned.close();
    await this.#syncClient.close();
    await this.#catalogStore.saveBeforeQuitting();
  }
}
