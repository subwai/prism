import type { Activity } from '#activity';
import type { FileInfoGroup } from '#file-info';
import type { SetAsideEdit } from '#outbox';
import type { FolderChange, FolderState, LibraryUpdate, PhotoEntry, ReadError } from '#photos';
import type { Rating } from '#ratings';
import type { ScreenContents } from '#screen-contents';
import type { ThumbnailResult, ThumbnailStillImage, ThumbnailUpdate } from '#thumbnails';
import type {
  PrismTrash,
  TrashChoices,
  TrashCounts,
  TrashDestination,
  TrashFileList,
  TrashLocation,
  TrashPlan,
  TrashProgress,
  TrashRunSummary,
  TrashUndoSummary,
} from '#trash';
import type { SerializedTreeListing } from '#tree-listing';
import type { ViewFacets, ViewSpec, ViewState } from '#views';

/**
 * What the window's page asks the library's worker directly, over the message port the main
 * process hands it, through the preload, when the library opens. The page may send anything, so
 * the worker checks every message and every argument.
 */
export interface PhotoWorkerAPI {
  getFolderState: (directoryId: string) => Promise<FolderState>;
  getEntry: (entryId: string) => Promise<PhotoEntry | null>;
  listSubfolders: (parentIds: string[]) => Promise<SerializedTreeListing>;
  listFoldersById: (folderIds: string[]) => Promise<SerializedTreeListing>;
  /** Returns text from `treeListingToText`, as `PhotosAPI.listWholeTree` explains. */
  listWholeTree: () => Promise<string>;
  reportScreenContents: (contents: ScreenContents) => Promise<void>;
  /** Forgets what the worker knows of the library's folders, so the next reads see them afresh. */
  refresh: () => void;
  storeThumbnail: (stillImage: ThumbnailStillImage) => Promise<ThumbnailResult>;
  rename: (
    entryId: string,
    name: string,
  ) => Promise<{ entry: PhotoEntry; changes: FolderChange[] }>;
  /** Rates an entry, or removes its rating with `null`. Resolves with the entry as rated. */
  rate: (entryId: string, rating: Rating | null) => Promise<PhotoEntry>;
  /** Every field the photo or video `entryId` holds in its file; see `PhotosAPI.readFileInfo`. */
  readFileInfo: (entryId: string) => Promise<FileInfoGroup[]>;
  openView: (spec: ViewSpec) => Promise<ViewState>;
  viewRows: (
    viewId: string,
    version: number,
    start: number,
    count: number,
  ) => Promise<PhotoEntry[] | null>;
  viewIndexOf: (viewId: string, version: number, entryId: string) => Promise<number | null>;
  viewFacets: (viewId: string) => Promise<ViewFacets>;
  viewTrashPlan: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashPlan | null>;
  viewTrashFiles: (
    viewId: string,
    version: number,
    choices: TrashChoices,
  ) => Promise<TrashFileList | null>;
  getTrashLocation: () => Promise<TrashLocation>;
  /**
   * Carries out the plan that `viewTrashPlan` makes from the same arguments. Rejects if that
   * version of the view is gone, or if the plan no longer goes to `destination`.
   */
  trashView: (
    viewId: string,
    version: number,
    choices: TrashChoices,
    destination: TrashDestination,
  ) => Promise<TrashRunSummary>;
  /** Puts back what a run moved. */
  undoTrash: (runId: string) => Promise<TrashUndoSummary>;
  prismTrash: () => Promise<PrismTrash | null>;
  prismTrashContents: (batchId: string) => Promise<TrashCounts>;
  putBackTrashBatch: (batchId: string) => Promise<TrashUndoSummary>;
  deleteTrashBatch: (batchId: string) => Promise<void>;
  emptyPrismTrash: () => Promise<void>;
  viewErrors: (viewId: string) => Promise<ReadError[]>;
  closeView: (viewId: string) => Promise<void>;
  /** See `OutboxAPI`; a folder library has none. */
  setAsideEdits: () => Promise<SetAsideEdit[]>;
  dismissSetAsideEdits: (opIds: string[]) => Promise<void>;
  /** See `PinnedOriginalsAPI`; a folder library has its originals at hand, so it pins none. */
  setFolderPinned: (folderId: string, isPinned: boolean) => Promise<string[]>;
}

/**
 * Everything the worker can do: the window's methods, plus those only the main process may
 * call, to find files and to convert photos the window cannot decode.
 */
export type PhotoBackend = PhotoWorkerAPI & {
  /** Finds an entry's path on disk, after checking it is inside the library's folder. */
  resolve: (entryId: string) => Promise<string>;
  /** The path of the file of the photo or video `entryId`. */
  original: (entryId: string) => Promise<string>;
  /** A full-size image of the photo `entryId`, for one that `needsConversion`, and its media type. */
  convertedOriginal: (entryId: string) => Promise<{ data: Uint8Array; type: string }>;
  /** The name of `entryId`'s cached thumbnail, or `null` if it has none yet. It never makes one. */
  cachedThumbnail: (entryId: string) => Promise<string | null>;
  /**
   * Starts reading every folder of the library again in full, in the background, unless such a
   * read is already running. Resolves at once.
   */
  readEveryFolder: () => Promise<void>;
  /**
   * Forgets every photo's details in the catalog, so each is read again, through the library's
   * own catalog writer. Resolves once that write is in.
   */
  forgetDetails: () => Promise<void>;
  /** As the app quits, saves Trash runs' manifests under way and stores the tree's listing. */
  saveBeforeQuitting: () => Promise<void>;
};

/** The worker asks the main process for a still image of a video, which only it can render. */
export interface StillImageRequest {
  kind: 'stillImageRequest';
  stillImage: { id: number; source: string; width: number; height: number };
}
/** The main process's answer to a `StillImageRequest` with the same `id`. */
export interface StillImageResponse {
  kind: 'stillImageResponse';
  stillImage: { id: number } & (
    | { kind: 'image'; image: Uint8Array }
    | { kind: 'error'; error: string }
  );
}

/**
 * The methods the worker answers when the window calls. The main process may call the rest of
 * `PhotoBackend` too.
 */
export const WINDOW_METHODS: ReadonlySet<string> = new Set([
  'closeView',
  'deleteTrashBatch',
  'dismissSetAsideEdits',
  'emptyPrismTrash',
  'getEntry',
  'getFolderState',
  'getTrashLocation',
  'listFoldersById',
  'listSubfolders',
  'listWholeTree',
  'openView',
  'prismTrash',
  'prismTrashContents',
  'putBackTrashBatch',
  'rate',
  'readFileInfo',
  'refresh',
  'rename',
  'reportScreenContents',
  'setAsideEdits',
  'setFolderPinned',
  'storeThumbnail',
  'trashView',
  'undoTrash',
  'viewErrors',
  'viewFacets',
  'viewIndexOf',
  'viewRows',
  'viewTrashFiles',
  'viewTrashPlan',
] satisfies (keyof PhotoWorkerAPI)[]);

/**
 * What the worker sends the window without being asked. It shares the port with responses to
 * calls, so each `kind` differs from theirs.
 */
export type WorkerEvent =
  /** An update of the library. */
  | { kind: 'update'; update: LibraryUpdate }
  /** Entries whose contents are out of date, sent ahead of the update that includes them. */
  | { kind: 'stale'; entryIds: string[] }
  /** A thumbnail of an entry on screen. */
  | { kind: 'thumbnail'; thumbnail: ThumbnailUpdate }
  /** How far a run to the Trash has got. */
  | { kind: 'trashProgress'; progress: TrashProgress }
  /** What the worker is busy with. */
  | { kind: 'activity'; activity: Activity };
