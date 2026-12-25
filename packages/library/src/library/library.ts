import type { PathChange } from '#changes/describe-changes';
import { LibraryChanges } from '#changes/library-changes';
import { type ContentInfo, noteRewritten, noteShown, type ShownFiles } from '#changes/shown-files';
import { DetailsReader } from '#details/details-reader';
import { entryOnDisk, resolveIn } from '#disk/entry-on-disk';
import { lookAtMediaFile } from '#disk/media-file';
import type { SafeWriter } from '#disk/safe-write/safe-writer';
import type { Share } from '#disk/share/share';
import type { FolderRead } from '#indexer/index-run';
import { Indexer } from '#indexer/indexer';
import { libraryActivity } from '#library/activity';
import { requireEntryId, requireString } from '#library/input-checks';
import { LibraryCopyCheck } from '#library/library-copy-check';
import {
  type LibraryOptions,
  type ResolvedLibraryOptions,
  resolveLibraryOptions,
} from '#library/library-options';
import { ALWAYS_VISIBLE, Scheduler } from '#scheduler/scheduler';
import type { Catalog, ReadDetails } from '@prism/catalog';
import { closeExifTool, type ListedFile, mediaKind, type ThumbnailSource } from '@prism/media';
import type {
  FolderChange,
  FolderState,
  PhotoEntry,
  Rating,
  SerializedTreeListing,
} from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';

// A file's inode is its number on its disk, which a rename or move keeps.

/** A folder opened as a library: its catalog, its indexer, its details reader, and what changes inside it. */
export class PhotoLibrary {
  private readonly controller = new AbortController();
  /** Aborts as the library closes. */
  readonly signal = this.controller.signal;
  /** Files whose contents the window was shown, so a change to one is shown again. */
  private readonly shownFiles: ShownFiles = new Map();
  /** The library's catalog of folders, photos, videos and ratings. */
  readonly catalog: Catalog;
  /** Reads the library's folders into the catalog. */
  readonly indexer: Indexer;
  /** Reads photos' EXIF details into the catalog. */
  readonly details: DetailsReader;
  private readonly changes: LibraryChanges;
  /** Orders every disk read, the library's and the window's; waits while the share is offline. */
  readonly scheduler = new Scheduler(this.signal, (error) => this.share.failedOffline(error));
  /** Each launch's check of every folder, and full reads of every folder; see `LibraryPasses`. */
  readonly checkEveryFolder: () => Promise<unknown>;
  readonly readEveryFolder: () => Promise<void>;
  /** What the library is busy with, which the status bar shows; see `libraryActivity`. */
  readonly activity: ReturnType<typeof libraryActivity>;

  /** Whether the folder can be reached, or its volume, such as a share, is offline. */
  readonly share: Share;
  /** Writes ratings and other changes into the library's originals; see `SafeWriter`. */
  readonly writer: SafeWriter;
  /** Whether Prism Host opened it, with an identity check; a host keeps its Trash inside it. */
  readonly isOnHost: boolean;

  private constructor(
    /** The folder's canonical path. */
    readonly root: string,
    options: ResolvedLibraryOptions,
  ) {
    const { connect, directoryReader, files, now, share, verifyIdentityBeforeRead, writer } =
      options;
    this.share = share;
    this.writer = writer;
    this.isOnHost = verifyIdentityBeforeRead;
    const { signal } = this;
    const resolve = (id: string) => this.resolve(id);
    this.catalog = connect(files, root);
    const { catalog, scheduler } = this;
    this.indexer = new Indexer({
      catalog,
      directoryReader,
      now,
      resolve,
      root,
      scheduler,
      share,
      signal,
      verifyIdentityBeforeRead,
    });
    const { carryThumbnail } = options;
    this.details = new DetailsReader({ carryThumbnail, catalog, root, scheduler, share, signal });
    const { details, indexer, shownFiles } = this;
    const { passes } = indexer;
    this.checkEveryFolder = () => passes.checkEveryFolder();
    this.readEveryFolder = () => passes.readEveryFolder();
    this.changes = new LibraryChanges({
      catalog,
      details,
      indexer,
      root,
      share,
      shownFiles,
      signal,
    });
    const copyCheck = new LibraryCopyCheck(root, share);
    this.activity = libraryActivity({ catalog, copyCheck, indexer, scheduler, share });
    // Skipped photos are read again once a forget is done.
    catalog.onDetailsForgotten(() => details.wake());
    // Changes made while the share was offline went unseen, so its return checks every folder.
    share.onChange((state) => {
      scheduler.setPaused('offline', state === 'offline');
      if (state === 'online') {
        passes.checkEveryFolderAgain().catch(() => null);
      }
    });
  }

  /**
   * Opens the folder at `root`, a canonical path; see `LibraryOptions`. Nothing here touches the
   * disk, so a slow or offline share opens from its catalog.
   */
  static open(root: string, options: LibraryOptions = {}): PhotoLibrary {
    requireString(root);
    return new PhotoLibrary(root, resolveLibraryOptions(root, options));
  }

  /** Hears that a forget of every photo's details is done; see `Catalog.onDetailsForgotten`. */
  onDetailsForgotten(listener: () => void): () => void {
    return this.catalog.onDetailsForgotten(listener);
  }

  /** Calls `listener` with folders whose subfolders or tiles changed, as reads or the catalog found. */
  onFoldersChanged(listener: Parameters<Catalog['onFoldersChanged']>[0]): () => void {
    const stops = [
      this.indexer.onContentsChanged((folderId) => listener({ folders: [folderId], tiles: [] })),
      this.catalog.onFoldersChanged(listener),
    ];
    return () => stops.map((stop) => stop());
  }

  /** Finds an entry on disk, checking it is inside the folder, even after following links. */
  async resolve(entryId: string): Promise<string> {
    this.signal.throwIfAborted();
    const canonical = await resolveIn(this.root, entryId);
    this.signal.throwIfAborted();
    return canonical;
  }

  /** Finds `entryId` on disk now, and notes it as shown, so the watcher reports changes. */
  async openMediaFile(entryId: string): Promise<ThumbnailSource> {
    this.share.throwIfOffline();
    const source = await lookAtMediaFile(await this.resolve(entryId));
    noteShown(this.shownFiles, entryId, source.info);
    return source;
  }

  /**
   * A photo or video as the catalog last listed it, without looking at the disk, which on a
   * network share is the slow part of finding a thumbnail. `null` if the catalog has not listed it
   * since it started keeping inodes; then a look at the disk is needed. Its thumbnail is as good
   * as shown, so it is noted as shown and the watcher reports a change to it.
   */
  async listedFile(entryId: string): Promise<ListedFile | null> {
    requireEntryId(entryId);
    this.signal.throwIfAborted();
    const [known] = await this.catalog.call('catalogEntriesAt', [entryId]);
    if (!known || !mediaKind(entryId) || known.kind === 'directory') {
      return null;
    }
    const { inode, modifiedMs, size } = known;
    if (inode === null || modifiedMs === null || size === null) {
      return null;
    }
    noteShown(this.shownFiles, entryId, { mtimeMs: modifiedMs, size });
    // IDs are paths inside the canonical root, as folders list them, and links are not listed.
    return { file: fileOfEntry(this.root, entryId), inode, modifiedMs, size };
  }

  async original(entryId: string): Promise<string> {
    return (await this.openMediaFile(entryId)).file;
  }

  /**
   * Whether the catalog read the folder to the end, or why this session's last read of it failed,
   * without its entries. Unless this session read it or failed to, it is read in the background.
   */
  async folderState(directoryId: string): Promise<FolderState> {
    requireEntryId(directoryId);
    this.signal.throwIfAborted();
    const failed = this.indexer.failedRead(directoryId);
    // It is read again once forgotten, or by a view.
    if (failed) {
      return { error: failed.error, missing: failed.missing, read: false };
    }
    this.readFolder(directoryId).catch(() => null);
    return { error: null, missing: false, read: await this.catalog.call('isIndexed', directoryId) };
  }

  /** The entry at `entryId` as the catalog last listed it, with its rating, or `null`. */
  listedEntry(entryId: string): Promise<PhotoEntry | null> {
    requireEntryId(entryId);
    this.signal.throwIfAborted();
    return this.catalog.call('entryAt', entryId);
  }

  /** Reads `directoryId` into the catalog unless this session did, at visible priority; see `Indexer.readIntoCatalog`. */
  readFolder(directoryId: string): Promise<FolderRead> {
    return this.indexer.readIntoCatalog(directoryId, ALWAYS_VISIBLE);
  }

  /** The folders the catalog knows inside each of `parentIds`, without waiting for any read. */
  listSubfolders(parentIds: string[]): Promise<SerializedTreeListing> {
    this.signal.throwIfAborted();
    return this.catalog.call('listSubfolders', parentIds);
  }

  /** The folders at `folderIds` as the catalog has them now, for when their tiles changed. */
  listFoldersById(folderIds: string[]): Promise<SerializedTreeListing> {
    this.signal.throwIfAborted();
    return this.catalog.call('listFoldersById', folderIds);
  }

  /** Every folder the catalog knows, as JSON, without waiting for any to be read. */
  listWholeTree(): Promise<string> {
    this.signal.throwIfAborted();
    return this.catalog.listWholeTree();
  }

  /** The entry at `id` as a read would list it now, or `null` if there is none to list. */
  entryAt(id: string, parentId: string): Promise<PhotoEntry | null> {
    return entryOnDisk(this.root, id, parentId);
  }

  /**
   * Looks at what the paths the watcher saw are now, and writes the changes to the catalog; see
   * `LibraryChanges.describe`. Paths that changed nothing shown are left out.
   */
  describeChanges(changes: PathChange[]): Promise<FolderChange[]> {
    return this.changes.describe(changes);
  }

  /**
   * Notes that the file of `entryId` was rewritten without changing what it shows, and stores it
   * as listed now, with the details read from it. The watcher's report of the rewrite then
   * changes nothing, so its thumbnail and original are not read again. Settles once the catalog
   * has it, so whoever hears the file is rewritten reads the new details, not the old ones.
   */
  storeRewrite(entry: PhotoEntry, info: ContentInfo, read: ReadDetails): Promise<void> {
    noteRewritten(this.shownFiles, entry.id, info);
    this.catalog.write({ entries: [entry], kind: 'list' });
    this.catalog.write({ details: [read], kind: 'storeDetails' });
    return this.catalog.committed();
  }

  /** Keeps the rating of an entry with no file of its own to keep it in; see `keepsRatingInFile`. */
  keepRating(entryId: string, rating: Rating | null): Promise<void> {
    return this.catalog.call('rate', entryId, rating);
  }

  /** Moves an entry on disk, and its rows in the catalog with it; see `LibraryChanges.move`. */
  move(
    from: string,
    to: string,
    onDisk: () => Promise<PhotoEntry | null>,
  ): Promise<{ entry: PhotoEntry; changes: FolderChange[] } | null> {
    return this.changes.move(from, to, onDisk);
  }

  /** Moves the ratings kept of `from`, and everything inside it, as it is renamed `to`. */
  moveRatings(from: string, to: string): Promise<void> {
    return this.catalog.call('moveRatings', from, to);
  }

  /**
   * Marks the folders that changed on disk, or every folder, to be read again when next asked for.
   */
  forget(directoryIds?: Iterable<string>): void {
    this.indexer.forget(directoryIds && [...directoryIds]);
    if (!directoryIds) {
      // Another library's writer may have forgotten every photo's details, which this writer's
      // count of them doesn't hear, so a refresh counts them again.
      this.catalog.call('countDetails').catch(() => null);
    }
  }

  /**
   * Starts forgetting the details of every photo in the catalog, so each is read again. The
   * library's own catalog writer does it a batch at a time.
   */
  forgetDetails(): Promise<void> {
    return this.catalog.call('forgetDetails');
  }

  /** Stores the tree's listing now, as the app quits; see `storeTreeListingNow`. */
  storeTreeListingNow(): Promise<void> {
    return this.catalog.call('storeTreeListingNow');
  }

  async close(): Promise<void> {
    this.controller.abort();
    await Promise.all([this.catalog.close(), closeExifTool()]);
  }
}
