import type { Activity } from '#activity';
import type { EntryMenuAction, EntryMenuOptions } from '#entry-menu';
import type { AdjustmentsSummary, FileInfoResult } from '#file-info';
import type { FolderSummary, OpenedFolders } from '#folders';
import type { LibrarySource } from '#hosts';
import type { Rating } from '#ratings';
import type { ScreenContents } from '#screen-contents';
import type { SiteCounts } from '#site-counts';
import type { ThumbnailResult, ThumbnailStillImage, ThumbnailUpdate } from '#thumbnails';
import type { SerializedTreeListing } from '#tree-listing';
import type { ViewFacets, ViewPreferences, ViewSpec, ViewState } from '#views';

/** A file or folder in the library, as the window shows it. */
export interface PhotoEntry {
  /** Names the entry for this session only. It is not an absolute path, so never use it as one. */
  id: string;
  parentId: string;
  name: string;
  kind: 'directory' | 'image' | 'video' | 'file';
  metadata?: PhotoMetadata;
  /** Missing until the catalog has read the photo's details. */
  exif?: PhotoExif;
  /**
   * The stars it is rated, if any. A photo or video keeps its rating in its own file, so it is
   * known once the catalog has read its details. A folder keeps its rating in the app; see
   * `keepsRatingInFile`.
   */
  rating?: Rating;
  /**
   * What a folder's tile shows, which the catalog stores on the folder's row. Missing on other
   * entries, and on folders the catalog has not worked it out for yet.
   */
  summary?: FolderSummary;
  /** Short SHA-256 hex digest of active Lightroom visual adjustments; absent or `null` when unedited. */
  adjustmentsHash?: string | null;
}

/** What the file system says about an entry's file. */
export interface PhotoMetadata {
  size: number;
  createdMs: number;
  modifiedMs: number;
  accessedMs: number;
  /**
   * The file's inode: the number the disk knows the file by, or `'0'` if the disk has none. The
   * catalog stores it so it can find the file's thumbnail without asking the disk. Entries read
   * from the catalog leave it out.
   */
  inode?: string;
}

/** What a photo's EXIF data says about how it was taken. Every field is missing if it has none. */
export interface PhotoExif {
  /** When it was taken, by the camera's clock, read as local time. */
  takenMs?: number;
  /** The camera's make and model, such as "Canon EOS R5". */
  camera?: string;
  lens?: string;
  iso?: number;
  /** The f-number, such as 2.8. */
  aperture?: number;
  exposureSeconds?: number;
  /** In millimetres, as the lens was set, not its 35 mm equivalent. */
  focalLength?: number;
  /** The keywords it was tagged with, in Windows Explorer, Lightroom and similar apps. */
  tags?: string[];
  /** The stars it was rated in XMP, the metadata that Prism, Lightroom and similar apps write. */
  rating?: Rating;
  /** What the site it was saved from counted of it, if its file says when they were counted. */
  siteCounts?: SiteCounts;
  /** The rating and tags in the photo's own file, only if its `.xmp` sidecar has it show others. */
  inFile?: Pick<PhotoExif, 'rating' | 'tags'>;
}

export interface PhotoFolder {
  id: string;
  name: string;
}

/** Whether a folder is on one of this computer's own disks or on a network share. */
export type FolderLocation = 'local' | 'network';

/** The folder the user opened, at the top of the library. */
export interface PhotoRoot extends PhotoFolder {
  location: FolderLocation;
  /**
   * Identifies this window's session in `media:` URLs. The main process serves those URLs to
   * this window only.
   */
  session: string;
  /** Where this library came from; omitted or `{ kind: 'folder' }` for local/SMB folders. */
  source?: LibrarySource;
  /**
   * Why the library took no edits when it was opened, until the worker's first `Activity` says how
   * it is now.
   */
  readOnlyReason?: string;
  /** Present when the local catalog copy was migrated by a newer Prism build and needs an update. */
  updateRequired?: string;
}

/** An entry or a folder that could not be read. */
export interface ReadError {
  entryId: string;
  /** Where it is in the library, such as `Trips/beach.jpg`, for showing; `.` for the library itself. */
  path: string;
  message: string;
}

/** A folder's entries as the catalog has them. Listing a folder never waits for the disk. */
/** What the catalog knows of a folder as a whole, without what is inside it. */
export interface FolderState {
  /** Whether the catalog has read the whole folder. */
  read: boolean;
  /** Why the folder could not be read at all, the last time this session tried. */
  error: string | null;
  /** Whether the folder is gone: it was moved, renamed or deleted. */
  missing: boolean;
}

/** An entry that was added, removed, renamed or rewritten on disk. */
export interface FolderChange {
  id: string;
  parentId: string;
  /** The entry as it is now, with its metadata, or `null` once it is gone. */
  entry: PhotoEntry | null;
  /** Whether it appeared, disappeared, or changed kind, so its folder's contents changed. */
  folderContentsChanged: boolean;
  /** Whether the file itself changed since its thumbnail or full-size image was read. */
  contentChanged: boolean;
}

/** The entries that changed on disk. */
export interface FolderChanges {
  changed: FolderChange[];
  /** Whether too much changed to list, or the system could not say what: read everything again. */
  everything: boolean;
}

/**
 * What changed in the library, sent as one message so the window applies it all in order:
 * changes on disk, if any, and the new state of the views after them. An update includes every
 * change sent before it, and none sent after it.
 */
export interface LibraryUpdate {
  changes: FolderChanges | null;
  views: ViewState[];
  /**
   * Folders whose list of subfolders changed in the catalog after a read of the disk. The tree
   * reloads them. Changes on disk name the folders they touch themselves, so they are not here.
   */
  folders?: string[];
  /**
   * Folders whose tiles changed, or that were read to the end. The tree reloads them in place.
   * `.` is the library's own folder.
   */
  tiles?: string[];
}

/** Returns the IDs of the entries whose thumbnails and full-size images are now out of date. */
export function findStaleEntryIds(changed: FolderChange[]): string[] {
  return changed.filter((change) => change.contentChanged || !change.entry).map(({ id }) => id);
}

/** The renamed entry and the changes it makes to folders' contents, or why renaming failed. */
export type RenameResult =
  | { kind: 'renamed'; entry: PhotoEntry; changes: FolderChange[] }
  | { kind: 'failed'; error: string };

/** What the window gets back from rating an entry: the entry with its new rating, or why it failed. */
export type RateResult = { kind: 'rated'; entry: PhotoEntry } | { kind: 'failed'; error: string };

/**
 * What the window can ask about the open library. The page builds it from two parts: the calls
 * to the main process, `PhotosMainAPI`, which the preload gives it, and the rest, which it makes
 * itself to the library's worker, over the port the preload hands it as the library opens.
 */
export interface PhotosAPI {
  /**
   * Opens a view: a folder's entries, or everything inside it, sorted and filtered as `spec`
   * says. The worker reads the view's folders into the catalog as it goes, and `onUpdate` sends
   * each new version of the view. Close it once nothing shows it.
   */
  openView: (spec: ViewSpec) => Promise<ViewState>;
  /**
   * Returns `count` of the view's entries, starting at `start`. Returns `null` once `version` is
   * no longer the view's current version, since rows of different versions don't fit together.
   */
  viewRows: (
    viewId: string,
    version: number,
    start: number,
    count: number,
  ) => Promise<PhotoEntry[] | null>;
  /**
   * Returns where `entryId` is in the view, or -1 if it is not there. Like `viewRows`, it returns
   * `null` once `version` is out of date.
   */
  viewIndexOf: (viewId: string, version: number, entryId: string) => Promise<number | null>;
  /** The values the view's photos have for each filter field. */
  viewFacets: (viewId: string) => Promise<ViewFacets>;
  /** The entries in the view's folders that could not be read so far, and why. */
  viewErrors: (viewId: string) => Promise<ReadError[]>;
  closeView: (viewId: string) => Promise<void>;
  /**
   * Subscribes to updates of the library: changes on disk and new versions of views, in order.
   * Returns the unsubscribe function.
   */
  onUpdate: (listener: (update: LibraryUpdate) => void) => () => void;
  /**
   * Subscribes to entries whose contents changed or are gone. The worker sends them as soon as it
   * notices, ahead of the update that includes them. Returns the unsubscribe function.
   */
  onStale: (listener: (entryIds: string[]) => void) => () => void;
  /** Subscribes to new thumbnails of entries on screen. Returns the unsubscribe function. */
  onThumbnail: (listener: (update: ThumbnailUpdate) => void) => () => void;
  /**
   * Subscribes to what the open library's worker is busy with. The listener hears the latest
   * state at once, then each change. Returns the unsubscribe function.
   */
  onActivity: (listener: (activity: Activity) => void) => () => void;
  openFolder: () => Promise<PhotoRoot | null>;
  /** Opens a library served by a paired Prism Host, receiving a worker port like `openFolder`. */
  openHostLibrary: (hostId: string, libraryId: string) => Promise<PhotoRoot>;
  /** Opens the library opened last again, a folder or a Prism Host's, after a reload or relaunch. */
  restoreLibrary: () => Promise<PhotoRoot | null>;
  /**
   * Subscribes to whether the catalog is being upgraded as a library opens, which can take a
   * minute on a large one. Returns the unsubscribe function.
   */
  onUpgrading: (listener: (upgrading: boolean) => void) => () => void;
  closeFolder: () => Promise<void>;
  /** The folders the tree had opened or closed the last time this library was open. */
  openedFolders: () => Promise<OpenedFolders>;
  /**
   * Remembers the tree's opened and closed folders for the next time the library opens. It
   * names the `session` they belong to, so a library opened since then does not take them.
   */
  rememberOpenedFolders: (session: string, folders: OpenedFolders) => Promise<void>;
  /** The folder inside the library that the window showed last, if it remembers one. */
  currentFolder: () => Promise<string | null>;
  /**
   * Remembers the folder inside the library that the window shows, to show it again the next
   * time the library opens. It names the `session`, as `rememberOpenedFolders` does.
   */
  rememberCurrentFolder: (session: string, folderId: string) => Promise<void>;
  /** How folders were last viewed, in any library, if it remembers. */
  viewPreferences: () => Promise<ViewPreferences | null>;
  /** Remembers how folders are viewed, for whichever folder opens next, after a launch too. */
  rememberViewPreferences: (preferences: ViewPreferences) => Promise<void>;
  /**
   * Whether the folder is there, as far as this session has read it, without its entries. The
   * worker reads the folder meanwhile, unless this session did.
   */
  getFolderState: (directoryId: string) => Promise<FolderState>;
  /** The entry at `entryId` as the catalog has it, with its rating, or `null` if it has none. */
  getEntry: (entryId: string) => Promise<PhotoEntry | null>;
  /** Returns the subfolders the catalog knows inside each of `parentIds`. */
  listSubfolders: (parentIds: string[]) => Promise<SerializedTreeListing>;
  /** Returns the folders `folderIds` themselves. The tree calls it when their tiles change. */
  listFoldersById: (folderIds: string[]) => Promise<SerializedTreeListing>;
  /**
   * Returns every folder the catalog knows, as text from `treeListingToText`. Text crosses
   * between processes in one copy, while tens of thousands of arrays are copied one by one.
   */
  listWholeTree: () => Promise<string>;
  /** Tells the worker what the window shows, so it does that disk work first; see `ScreenContents`. */
  reportScreenContents: (contents: ScreenContents) => Promise<void>;
  /** Makes the worker forget what it knows of the library's folders, so they are read again. */
  refresh: () => Promise<void>;
  /** Stores a still image the window took of a video as that video's thumbnail. */
  storeThumbnail: (stillImage: ThumbnailStillImage) => Promise<ThumbnailResult>;
  getOriginalURL: (entryId: string) => Promise<string>;
  /** Pauses or resumes background work in every open library, as the menu's item does. */
  pauseBackgroundWork: (paused: boolean) => Promise<void>;
  /**
   * Calls `listener` with whether background work is paused, as soon as the main process says,
   * and again each time it is paused or resumed, from any window or the menu.
   */
  onBackgroundWorkPaused: (listener: (paused: boolean) => void) => () => void;
  /**
   * Opens the system's right-click menu for an entry, with actions such as revealing it in
   * Finder. Resolves once the menu closes, with the action left for the window, if any.
   */
  showEntryMenu: (entryId: string, options: EntryMenuOptions) => Promise<EntryMenuAction | null>;
  /** Renames an entry within its folder. A name already taken is an error, never a replacement. */
  renameEntry: (entryId: string, name: string) => Promise<RenameResult>;
  /**
   * Rates an entry, or removes its rating with `null`. A photo's rating is written into its
   * file; anything else's is kept by the app.
   */
  rateEntry: (entryId: string, rating: Rating | null) => Promise<RateResult>;
  /**
   * Reads every field the photo or video `entryId` holds in its file, for the viewer's Info
   * panel. It reads the file itself, so it fails while the share is offline.
   */
  readFileInfo: (entryId: string) => Promise<FileInfoResult>;
  /** The edits made to `entryId` in Lightroom, from the catalog; `null` if it knows of none. */
  readAdjustments: (entryId: string) => Promise<AdjustmentsSummary | null>;
}
