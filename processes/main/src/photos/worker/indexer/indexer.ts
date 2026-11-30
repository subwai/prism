import { FolderStates } from '#photos/worker/indexer/folder-states';
import { FolderSync, type FolderSyncSources } from '#photos/worker/indexer/folder-sync';
import { isUnchanged, wasReadSince } from '#photos/worker/indexer/folder-times';
import { type FoundAs, walkFolders } from '#photos/worker/indexer/folder-walk';
import type { FolderRead, IndexOptions, IndexRun } from '#photos/worker/indexer/index-run';
import { LibraryWalker } from '#photos/worker/indexer/library-walker';
import { trackWalks } from '#photos/worker/indexer/walks';
import { foldersWrittenBy } from '#photos/worker/indexer/write-changed-entries';
import type { CurrentPriority, Scheduler } from '#photos/worker/scheduler/scheduler';
import type { LastFolderRead, Scope } from '@prism/catalog';
import { errorMessage, type ReadError } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

export interface IndexerSources extends FolderSyncSources {
  /** Orders every read of the disk. */
  scheduler: Scheduler;
}

/** What `Indexer.isReadAlready` asks about a folder a walk found. */
interface SkipQuestion {
  folder: string;
  found: FoundAs;
  /** What the catalog kept of each folder's last read, as the walk listed them. */
  lastReads: Map<string, LastFolderRead>;
  options: IndexOptions;
  priority: CurrentPriority;
}

/** What `Indexer.walk` walks, and whom it tells as it goes. */
interface WalkRequest {
  scope: Scope;
  /** Stops the walk. */
  signal: AbortSignal;
  options: IndexOptions;
  /** Called with how many folders the walk has looked at, of how many it has found so far. */
  onProgress: (looked: number, found: number) => void;
  /** Called with each folder's read as it ends. */
  onRead: (folder: string, read: FolderRead) => void;
}

/**
 * Keeps the catalog true to the disk.
 * - Each folder is read once a session, breadth first. Reads run in the background, apart from
 *   the folder a view opens on and the folders on screen.
 * - Only what differs from the catalog is written. Reopening a library the catalog already holds
 *   is then a walk of folder reads and looks at files that writes almost nothing, while its views
 *   already show it.
 * - After that, the watcher keeps the folders read this session up to date.
 */
export class Indexer {
  /** What this session knows of each folder: read, checked, or failed. */
  private readonly states = new FolderStates();
  /** Reads one folder at a time from the disk into the catalog. */
  private readonly folderSync: FolderSync;
  /** How far each walk under way has got, which the status bar shows. */
  readonly walks = trackWalks();
  /** Walks every folder of the library: each launch's check, full reads, and the share's return. */
  readonly walker: LibraryWalker;

  constructor(private readonly sources: IndexerSources) {
    this.folderSync = new FolderSync(sources, this.states);
    const { catalog, now, root, scheduler, signal } = sources;
    const storedTimes = (folderId: string) => this.states.timesOf(folderId);
    this.walker = new LibraryWalker({
      catalog,
      isUnchanged: (folderId, priority) =>
        isUnchanged({ root, scheduler, storedTimes }, folderId, priority),
      now,
      read: (folderId, resolving, priority) => this.scheduleRead(folderId, resolving, priority),
      scheduler,
      signal,
      states: this.states,
      walks: this.walks,
    });
    // A folder whose rows did not reach the catalog is read again when next asked for.
    sources.catalog.onWriteFailed((writes) => this.forget(foldersWrittenBy(writes)));
  }

  /**
   * Calls `listener` with each folder whose contents a read changed for the window, once the
   * change is written to the catalog: the read found other subfolders, read the folder to the end
   * for the first time, or failed.
   */
  onContentsChanged(listener: (folderId: string) => void): () => void {
    return this.folderSync.onContentsChanged(listener);
  }

  /** Reads the folders of `scope` the catalog may have wrong, until done or `signal` aborts. */
  index(scope: Scope, signal: AbortSignal, options: IndexOptions = {}): IndexRun {
    const progress = { error: null as string | null, errors: [] as ReadError[], finished: false };
    const walk = this.walks.start(options.fullRead ?? false);
    const done = (async () => {
      try {
        await this.walk({
          onProgress: walk.progress,
          onRead: (folder, read) => {
            progress.errors.push(...read.errors);
            if (folder === scope.directoryId) {
              progress.error = read.error;
            }
          },
          options,
          scope,
          signal,
        });
      } catch (error) {
        progress.error ??= errorMessage(error);
      } finally {
        progress.finished = true;
        walk.end();
      }
    })();
    return Object.assign(progress, { done, walk: walk.walk });
  }

  /**
   * Walks the folders of `scope`, reading the ones the catalog may have wrong. What the catalog
   * keeps of each folder's last read comes with the list of folders to walk, so the walk asks the
   * catalog nothing more per folder.
   */
  private async walk({ scope, signal, options, onProgress, onRead }: WalkRequest) {
    const lastReads = new Map<string, LastFolderRead>();
    await walkFolders({
      listKnownFolders: async () => {
        const listed = await this.sources.catalog.call('lastReadsToWalk', scope.directoryId);
        for (const lastRead of listed) {
          lastReads.set(lastRead.folderId, lastRead);
        }
        return listed.map((lastRead) => lastRead.folderId);
      },
      onProgress,
      onRead,
      read: async (folder, found, priority) =>
        (await this.isReadAlready({ folder, found, lastReads, options, priority }))
          ? this.skipRead(folder)
          : this.scheduleRead(folder, found !== 'listed', priority),
      scope,
      signal,
    });
  }

  /**
   * Whether the catalog already has `folder` right, so the walk skips it:
   * - this session read it;
   * - this session found its folder times unchanged, unless the walk reads every folder in full
   *   or the folder is the scope's own, which is on screen;
   * - a full read taken up again finds it read since it began;
   * - or its folder times hold now.
   */
  private async isReadAlready({
    folder,
    found,
    lastReads,
    options,
    priority,
  }: SkipQuestion): Promise<boolean> {
    const { fullRead = false, readSince } = options;
    const state = this.states.stateOf(folder);
    if (state?.kind === 'read') {
      return true;
    }
    // The scope's own folder is on screen, so it is read unless this session read it already.
    if (state?.kind === 'checked' && !fullRead && found !== 'own') {
      return true;
    }
    if (readSince !== undefined && wasReadSince(lastReads.get(folder), readSince)) {
      return true;
    }
    // A read that failed this session forgot the folder times the walk listed as it began.
    if (fullRead || found !== 'known' || state?.kind === 'failed') {
      return false;
    }
    const storedTimes = (id: string) => lastReads.get(id)?.times ?? null;
    if (!(await isUnchanged({ ...this.sources, storedTimes }, folder, priority))) {
      return false;
    }
    // Later walks this session leave it alone, rather than look at its times again.
    this.states.markChecked(folder, this.sources.now());
    return true;
  }

  /**
   * Skips reading `folderId`, which the catalog already has right, and settles once the rows
   * another read wrote of it are there. It returns no subfolders: the walk lists them from the
   * catalog once it runs out of folders.
   */
  private async skipRead(folderId: string): Promise<FolderRead> {
    await this.waitForWrites(folderId);
    return { error: null, errors: [], missing: false, subfolders: [] };
  }

  /**
   * Reads `folderId` into the catalog at `priority`, unless it was read this session, and
   * settles once its rows are there for the window to read. The window named the folder, so it
   * is resolved on disk, which checks that it is inside the library.
   */
  async readIntoCatalog(folderId: string, priority: CurrentPriority): Promise<FolderRead> {
    const read = await this.scheduleRead(folderId, true, priority);
    await this.waitForWrites(folderId);
    return read;
  }

  /** The failed read of `folderId`, if its last read this session failed. */
  failedRead(folderId: string): FolderRead | undefined {
    return this.states.failureOf(folderId);
  }

  /** Settles once the rows of `folderId` written so far are in the catalog. */
  private waitForWrites(folderId: string) {
    return this.folderSync.waitForWrites(folderId);
  }

  /**
   * Reads `folderId` in the scheduler unless it was read this session. A read of it that is
   * waiting or under way is shared, because the scheduler joins jobs with the same key. The
   * shared read then runs at the highest priority of those who asked.
   */
  private scheduleRead(
    folderId: string,
    resolving: boolean,
    priority: CurrentPriority,
  ): Promise<FolderRead> {
    if (this.states.isRead(folderId)) {
      // Its subfolders are already in the catalog, and the window reads them from there.
      return Promise.resolve({ error: null, errors: [], missing: false, subfolders: [] });
    }
    return this.sources.scheduler
      .run('folder', `read ${folderId}`, priority, async () => {
        this.states.startRead(folderId);
        try {
          return await this.folderSync.readFromDisk(folderId, resolving);
        } finally {
          this.states.endRead(folderId);
        }
      })
      .catch((error: unknown): FolderRead => {
        const message = errorMessage(error);
        return {
          error: message,
          errors: [{ entryId: folderId, message, path: folderId }],
          missing: false,
          subfolders: [],
        };
      });
  }

  /** Marks folders to be read again because they changed; every folder if none are given. */
  forget(folderIds?: Iterable<string>): void {
    this.states.forget(folderIds);
  }

  /** Forgets `folderId` and every folder inside it, which went away with it. */
  forgetInside(folderId: string): void {
    this.states.forgetInside(folderId);
  }

  /** Notes that the app moved `from` to `to` with its rows; see `FolderStates.moved`. */
  moved(from: string, to: string): void {
    this.states.moved(from, to);
  }
}
