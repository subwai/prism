import type { Activity } from '#activity';
import type { AdjustmentsSummary, FileInfoGroup } from '#file-info';
import type { OutboxAPI } from '#outbox';
import type { FolderChange, LibraryUpdate, PhotoEntry, PhotosAPI } from '#photos';
import type { PinnedOriginalsAPI } from '#pinned-originals';
import type { Rating } from '#ratings';
import type { ThumbnailUpdate } from '#thumbnails';
import type {
  TrashAPI,
  TrashChoices,
  TrashDestination,
  TrashProgress,
  TrashRunSummary,
  TrashUndoSummary,
} from '#trash';

/**
 * What the window's page asks the library's worker directly, over the message port the main
 * process hands it, through the preload, when the library opens. The page may send anything, so
 * the worker checks every message and every argument.
 */
export interface PhotoWorkerAPI
  extends
    Pick<
      PhotosAPI,
      | 'closeView'
      | 'getEntry'
      | 'getFolderState'
      | 'listFoldersById'
      | 'listSubfolders'
      | 'listWholeTree'
      | 'openView'
      | 'reportScreenContents'
      | 'storeThumbnail'
      | 'viewErrors'
      | 'viewFacets'
      | 'viewIndexOf'
      | 'viewRows'
    >,
    Pick<
      TrashAPI,
      'getTrashLocation' | 'prismTrash' | 'prismTrashContents' | 'viewTrashFiles' | 'viewTrashPlan'
    >,
    // A folder library has no edits set aside, and pins nothing, as its originals are at hand.
    Pick<OutboxAPI, 'dismissSetAsideEdits' | 'setAsideEdits'>,
    PinnedOriginalsAPI {
  /** Forgets what the worker knows of the library's folders, so the next reads see them afresh. */
  refresh: () => void;
  rename: (
    entryId: string,
    name: string,
  ) => Promise<{ entry: PhotoEntry; changes: FolderChange[] }>;
  /** Rates an entry, or removes its rating with `null`. Resolves with the entry as rated. */
  rate: (entryId: string, rating: Rating | null) => Promise<PhotoEntry>;
  /** Every field the photo or video `entryId` holds in its file; see `PhotosAPI.readFileInfo`. */
  readFileInfo: (entryId: string) => Promise<FileInfoGroup[]>;
  /** The edits made to the photo `entryId` in Lightroom; see `PhotosAPI.readAdjustments`. */
  readAdjustments: (entryId: string) => Promise<AdjustmentsSummary | null>;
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
  putBackTrashBatch: (batchId: string) => Promise<TrashUndoSummary>;
  deleteTrashBatch: (batchId: string) => Promise<void>;
  emptyPrismTrash: () => Promise<void>;
}

/**
 * How large a photo the window needs: a `preview` fills the screen and is quick to make, and
 * `full` has every pixel, for zooming in. It matters only to a photo that is converted.
 */
export type OriginalSize = 'full' | 'preview';

/** What the window shows for a photo or video. */
export type OriginalToShow =
  /** Its own file, at this path. */
  | { kind: 'file'; file: string }
  /** An image converted from it, and its media type. */
  | { kind: 'bytes'; data: Uint8Array; type: string };

/**
 * Everything the worker can do: the window's methods, plus those only the main process may
 * call, to find files and to convert photos the window cannot decode.
 */
export type PhotoBackend = PhotoWorkerAPI & {
  /** Finds an entry's path on disk, after checking it is inside the library's folder. */
  resolve: (entryId: string) => Promise<string>;
  /** The path of the file of the photo or video `entryId`. */
  original: (entryId: string) => Promise<string>;
  /**
   * What the window shows for the photo or video `entryId`: its file, or an image converted from
   * it when the photo `needsConversion`. With `isUnedited`, a photo is shown as it was before the
   * edits made to it in Lightroom.
   */
  originalToShow: (
    entryId: string,
    size: OriginalSize,
    isUnedited?: boolean,
  ) => Promise<OriginalToShow>;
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
  /**
   * Sets which folder IDs are excluded from window-facing reads while hidden folders are locked.
   * Only the main process may call this; the window never sees or controls it directly.
   */
  setExcludedFolders: (folders: string[]) => Promise<void>;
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
  'readAdjustments',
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
