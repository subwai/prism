import { HiddenGuard } from '#photos/hidden-guard';
import {
  requireEntryId,
  requireFolderIds,
  requireScreenContents,
  requireStillImage,
} from '#photos/validate';
import { type BackendTrash, createBackendTrash } from '#photos/worker/messages/backend-trash';
import { NO_OUTBOX } from '#photos/worker/messages/no-outbox';
import { NO_PINNED_ORIGINALS } from '#photos/worker/messages/no-pinned-originals';
import {
  findCachedThumbnail,
  storeVideoStillImage,
} from '#photos/worker/on-screen/cached-thumbnails';
import { WindowWork, type WindowWorkSources } from '#photos/worker/on-screen/window-work';
import type { LibraryViews } from '#photos/worker/views/library-views';
import {
  ALWAYS_VISIBLE,
  editUnlessCopy,
  fileInfoOf,
  type PhotoLibrary,
  rateEntry,
  renameEntry,
} from '@prism/library';
import {
  type Conversions,
  conversions,
  convertedPhoto,
  type StillImageReader,
  summarizeAdjustments,
  type ThumbnailCache,
  thumbnailCarrierOf,
} from '@prism/media';
import {
  type AdjustmentsSummary,
  type FileInfoGroup,
  type FolderChange,
  type FolderState,
  needsConversion,
  type OriginalSize,
  type OriginalToShow,
  type PhotoBackend,
  type PhotoEntry,
  type Rating,
  type ReadError,
  type ScreenContents,
  type SerializedTreeListing,
  type ThumbnailResult,
  type ThumbnailStillImage,
  type ViewFacets,
  type ViewSpec,
  type ViewState,
  type WorkerEvent,
} from '@prism/shared';

// Facets are the values a view can be filtered by, such as its cameras, with how many photos have
// each.

/** What a library worker's backend needs to serve its windows and the main process. */
export interface WorkerBackendOptions {
  /** The library engine reading and editing the opened folder. */
  library: PhotoLibrary;
  /** The views open in this worker's windows. */
  views: LibraryViews;
  /** Where generated thumbnails are cached on disk. */
  cache: ThumbnailCache;
  /** Reads video still images from the system; the window takes the ones it cannot. */
  stillImage?: StillImageReader;
  /** Sends the window events it did not ask for, such as thumbnails and Trash progress. */
  sendEvent?: (event: WorkerEvent) => void;
  /** Called when a directory rename succeeds so main keeps hidden-folder paths aligned. */
  onFolderRenamed?: (from: string, to: string) => void;
  /** Full-size conversion cache and runner; overridden in unit tests to avoid real decoders. */
  conversions?: Conversions;
  /** Generates a cached thumbnail; overridden in unit tests to avoid real image decoding. */
  generateThumbnail?: WindowWorkSources['generateThumbnail'];
  /** Reads a folder's tile into the catalog; overridden in unit tests to observe scheduling. */
  readTile?: WindowWorkSources['readTile'];
}

/**
 * What a library worker does for its windows and the main process. Its public methods are the
 * ones `serve` answers, so everything else is a `#` private member.
 */
export class WorkerBackend implements PhotoBackend {
  readonly #library: PhotoLibrary;
  readonly #views: LibraryViews;
  readonly #cache: ThumbnailCache;
  readonly #work: WindowWork;
  readonly #conversions: Conversions;
  readonly #trash: BackendTrash;
  readonly #hidden = new HiddenGuard();
  readonly #onFolderRenamed: ((from: string, to: string) => void) | undefined;

  constructor(options: WorkerBackendOptions) {
    const { cache, library, sendEvent = () => null, stillImage, views } = options;
    this.#library = library;
    this.#views = views;
    this.#trash = createBackendTrash(library, views, sendEvent);
    this.viewTrashFiles = this.#trash.viewTrashFiles;
    this.viewTrashPlan = this.#trash.viewTrashPlan;
    this.getTrashLocation = this.#trash.getTrashLocation;
    this.trashView = this.#trash.trashView;
    this.undoTrash = this.#trash.undoTrash;
    this.prismTrash = this.#trash.prismTrash;
    this.prismTrashContents = this.#trash.prismTrashContents;
    this.putBackTrashBatch = this.#trash.putBackTrashBatch;
    this.deleteTrashBatch = this.#trash.deleteTrashBatch;
    this.emptyPrismTrash = this.#trash.emptyPrismTrash;
    this.#cache = cache;
    this.#onFolderRenamed = options.onFolderRenamed;
    this.#work = new WindowWork({
      cache: this.#cache,
      generateThumbnail: options.generateThumbnail,
      library,
      readTile: options.readTile,
      sendThumbnail: (thumbnail) => sendEvent({ kind: 'thumbnail', thumbnail }),
      stillImage,
      views,
    });
    this.#conversions =
      options.conversions ??
      conversions((key, work) => library.scheduler.run('conversion', key, ALWAYS_VISIBLE, work));
  }

  /** The key of the entry's thumbnail if it is cached; see `findCachedThumbnail`. */
  async cachedThumbnail(entryId: string): Promise<string | null> {
    requireEntryId(entryId);
    return this.#hidden.isHidden(entryId)
      ? null
      : await findCachedThumbnail(this.#library, this.#cache, entryId);
  }

  /** Makes a video's thumbnail from a still image the window took; see `storeVideoStillImage`. */
  async storeThumbnail(stillImage: ThumbnailStillImage): Promise<ThumbnailResult> {
    requireStillImage(stillImage);
    this.#hidden.assertVisible(stillImage.entryId);
    return await storeVideoStillImage(this.#library, this.#cache, stillImage);
  }

  /** What the window shows for `entryId`: its file, or a conversion of a photo that needs one. */
  async originalToShow(
    entryId: string,
    size: OriginalSize,
    isUnedited = false,
  ): Promise<OriginalToShow> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    const file = await this.#library.openMediaFile(entryId);
    const source = isUnedited ? { ...file, adjustments: null } : file;
    return needsConversion(entryId, source.adjustments?.hash)
      ? { ...(await convertedPhoto(this.#conversions, source, size)), kind: 'bytes' }
      : { file: source.file, kind: 'file' };
  }

  reportScreenContents(contents: ScreenContents): Promise<void> {
    requireScreenContents(contents);
    this.#work.updateScreen(this.#hidden.filterScreenContents(contents));
    return Promise.resolve();
  }

  closeView(viewId: string): Promise<void> {
    return this.#views.close(viewId);
  }
  getFolderState(directoryId: string): Promise<FolderState> {
    requireEntryId(directoryId);
    if (this.#hidden.isHidden(directoryId)) {
      return Promise.resolve({ error: null, missing: true, read: true });
    }
    return this.#library.folderState(directoryId);
  }
  getEntry(entryId: string): Promise<PhotoEntry | null> {
    requireEntryId(entryId);
    return this.#hidden.isHidden(entryId)
      ? Promise.resolve(null)
      : this.#library.listedEntry(entryId);
  }
  listSubfolders(parentIds: string[]): Promise<SerializedTreeListing> {
    requireFolderIds(parentIds);
    return this.#library.listSubfolders(parentIds);
  }
  listFoldersById(folderIds: string[]): Promise<SerializedTreeListing> {
    requireFolderIds(folderIds);
    return this.#library.listFoldersById(folderIds);
  }
  listWholeTree(): Promise<string> {
    return this.#library.listWholeTree();
  }
  openView(spec: ViewSpec): Promise<ViewState> {
    return this.#views.open(spec);
  }
  original(entryId: string): Promise<string> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return this.#library.original(entryId);
  }
  rate(entryId: string, rating: Rating | null): Promise<PhotoEntry> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    const carryThumbnail = thumbnailCarrierOf(this.#cache);
    return editUnlessCopy(this.#library.root, () =>
      rateEntry({ carryThumbnail, entryId, library: this.#library, stars: rating }),
    );
  }
  readFileInfo(entryId: string): Promise<FileInfoGroup[]> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return fileInfoOf(this.#library, entryId);
  }
  async readAdjustments(entryId: string): Promise<AdjustmentsSummary | null> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return summarizeAdjustments(await this.#library.catalog.call('entryAdjustmentsAt', entryId));
  }

  /** Finds or remakes thumbnails of entries on screen whose contents changed; window cannot call. */
  remakeStaleThumbnails(entryIds: string[]): void {
    this.#work.remakeStaleThumbnails(entryIds);
  }
  readEveryFolder(): Promise<void> {
    this.#library.readEveryFolder().catch(() => null);
    return Promise.resolve();
  }
  forgetDetails(): Promise<void> {
    return this.#library.forgetDetails();
  }
  refresh(): void {
    this.#library.forget();
    this.#views.reloadOpenViews();
    this.#work.startOver();
  }
  async rename(
    entryId: string,
    name: string,
  ): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    const { changes, entry } = await editUnlessCopy(this.#library.root, () =>
      renameEntry(this.#library, entryId, name),
    );
    if (entry.kind === 'directory' && entry.id !== entryId) {
      this.#onFolderRenamed?.(entryId, entry.id);
    }
    return { changes, entry };
  }
  resolve(entryId: string): Promise<string> {
    requireEntryId(entryId);
    this.#hidden.assertVisible(entryId);
    return this.#library.resolve(entryId);
  }
  async setExcludedFolders(folders: string[]): Promise<void> {
    requireFolderIds(folders);
    await this.#library.catalog.call('setExcludedFolders', this.#hidden.setExcluded(folders));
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
  readonly viewTrashFiles: BackendTrash['viewTrashFiles'];
  readonly viewTrashPlan: BackendTrash['viewTrashPlan'];
  readonly getTrashLocation: BackendTrash['getTrashLocation'];
  readonly trashView: BackendTrash['trashView'];
  readonly undoTrash: BackendTrash['undoTrash'];
  readonly prismTrash: BackendTrash['prismTrash'];
  readonly prismTrashContents: BackendTrash['prismTrashContents'];
  readonly putBackTrashBatch: BackendTrash['putBackTrashBatch'];
  readonly deleteTrashBatch: BackendTrash['deleteTrashBatch'];
  readonly emptyPrismTrash: BackendTrash['emptyPrismTrash'];
  readonly setAsideEdits = NO_OUTBOX.setAsideEdits;
  readonly dismissSetAsideEdits = NO_OUTBOX.dismissSetAsideEdits;
  readonly setFolderPinned = NO_PINNED_ORIGINALS.setFolderPinned;
  async saveBeforeQuitting(): Promise<void> {
    await Promise.all([this.#trash.saveOpenBatches(), this.#library.storeTreeListingNow()]);
  }
}
