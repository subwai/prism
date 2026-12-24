import { PLAN_CHANGED } from '#photos/plan-changed';
import {
  requireEntryId,
  requireFolderIds,
  requireScreenContents,
  requireStillImage,
  requireString,
} from '#photos/validate';
import { NO_OUTBOX } from '#photos/worker/messages/no-outbox';
import { NO_PINNED_ORIGINALS } from '#photos/worker/messages/no-pinned-originals';
import {
  findCachedThumbnail,
  storeVideoStillImage,
} from '#photos/worker/on-screen/cached-thumbnails';
import { WindowWork, type WindowWorkSources } from '#photos/worker/on-screen/window-work';
import type { LibraryViews } from '#photos/worker/views/library-views';
import { trashPlans } from '#photos/worker/views/view-trash-plans';
import {
  ALWAYS_VISIBLE,
  editUnlessCopy,
  fileInfoOf,
  type PhotoLibrary,
  rateEntry,
  renameEntry,
  type TrashService,
  trashService,
} from '@prism/library';
import {
  type Conversions,
  conversions,
  type ConvertedPhoto,
  convertedPhoto,
  type StillImageReader,
  type ThumbnailCache,
  thumbnailCarrierOf,
} from '@prism/media';
import type {
  FileInfoGroup,
  FolderChange,
  FolderState,
  PhotoBackend,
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
  WorkerEvent,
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
  readonly #trashPlans: ReturnType<typeof trashPlans>;
  readonly #cache: ThumbnailCache;
  readonly #work: WindowWork;
  readonly #conversions: Conversions;
  readonly #trash: TrashService;

  constructor(options: WorkerBackendOptions) {
    const { cache, library, sendEvent = () => null, stillImage, views } = options;
    this.#library = library;
    this.#views = views;
    this.#trashPlans = trashPlans(library.catalog, views);
    this.#trash = trashService(library, (progress) =>
      sendEvent({ kind: 'trashProgress', progress }),
    );
    this.#cache = cache;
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
    return await findCachedThumbnail(this.#library, this.#cache, entryId);
  }

  /** Makes a video's thumbnail from a still image the window took; see `storeVideoStillImage`. */
  async storeThumbnail(stillImage: ThumbnailStillImage): Promise<ThumbnailResult> {
    requireStillImage(stillImage);
    return await storeVideoStillImage(this.#library, this.#cache, stillImage);
  }

  /** A conversion of the HEIF or TIFF photo `entryId`, which the window cannot read itself. */
  async convertedOriginal(entryId: string): Promise<ConvertedPhoto> {
    return convertedPhoto(this.#conversions, await this.#library.openMediaFile(entryId));
  }

  reportScreenContents(contents: ScreenContents): Promise<void> {
    requireScreenContents(contents);
    this.#work.updateScreen(contents);
    return Promise.resolve();
  }

  closeView(viewId: string): Promise<void> {
    return this.#views.close(viewId);
  }
  getFolderState(directoryId: string): Promise<FolderState> {
    return this.#library.folderState(directoryId);
  }
  getEntry(entryId: string): Promise<PhotoEntry | null> {
    return this.#library.listedEntry(entryId);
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
    return this.#library.original(entryId);
  }
  rate(entryId: string, rating: Rating | null): Promise<PhotoEntry> {
    const carryThumbnail = thumbnailCarrierOf(this.#cache);
    return editUnlessCopy(this.#library.root, () =>
      rateEntry({ carryThumbnail, entryId, library: this.#library, stars: rating }),
    );
  }
  readFileInfo(entryId: string): Promise<FileInfoGroup[]> {
    return fileInfoOf(this.#library, entryId);
  }

  /**
   * Finds or makes again the thumbnails of entries on screen whose contents changed, after the
   * window was sent word that they are stale; see `reportChanges`. The window cannot call it.
   */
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

  rename(entryId: string, name: string): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    return editUnlessCopy(this.#library.root, () => renameEntry(this.#library, entryId, name));
  }

  resolve(entryId: string): Promise<string> {
    return this.#library.resolve(entryId);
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
    return this.#trashPlans.files(viewId, version, choices);
  }

  viewTrashPlan(viewId: string, version: number, choices: TrashChoices): Promise<TrashPlan | null> {
    return this.#trashPlans.plan(viewId, version, choices);
  }

  getTrashLocation(): Promise<TrashLocation> {
    return this.#trash.getTrashLocation();
  }

  async trashView(
    viewId: string,
    version: number,
    choices: TrashChoices,
    destination: TrashDestination,
  ): Promise<TrashRunSummary> {
    requireString(destination);
    return await editUnlessCopy(this.#library.root, async () => {
      const plan = await this.#trashPlans.plan(viewId, version, choices);
      if (!plan) {
        throw new Error(PLAN_CHANGED);
      }
      const view = this.#views.specOf(viewId);
      return this.#trash.trashPlan({ plan, to: destination, view });
    });
  }

  undoTrash(runId: string): Promise<TrashUndoSummary> {
    return editUnlessCopy(this.#library.root, () => this.#trash.undoTrash(runId));
  }

  prismTrash(): Promise<PrismTrash | null> {
    return this.#trash.prismTrash();
  }

  prismTrashContents(batchId: string): Promise<TrashCounts> {
    return this.#trash.prismTrashContents(batchId);
  }

  putBackTrashBatch(batchId: string): Promise<TrashUndoSummary> {
    return editUnlessCopy(this.#library.root, () => this.#trash.putBackTrashBatch(batchId));
  }

  deleteTrashBatch(batchId: string): Promise<void> {
    return editUnlessCopy(this.#library.root, () => this.#trash.deleteTrashBatch(batchId));
  }

  emptyPrismTrash(): Promise<void> {
    return editUnlessCopy(this.#library.root, () => this.#trash.emptyPrismTrash());
  }

  readonly setAsideEdits = NO_OUTBOX.setAsideEdits;
  readonly dismissSetAsideEdits = NO_OUTBOX.dismissSetAsideEdits;

  readonly setFolderPinned = NO_PINNED_ORIGINALS.setFolderPinned;

  async saveBeforeQuitting(): Promise<void> {
    await Promise.all([this.#trash.saveOpenBatches(), this.#library.storeTreeListingNow()]);
  }
}
