import { FolderStates } from '#indexer/folder-states';
import { FolderSync, type FolderSyncSources } from '#indexer/folder-sync';
import { isUnchanged } from '#indexer/folder-times';
import type { FolderRead, IndexOptions, IndexRun } from '#indexer/index-run';
import { LibraryPasses } from '#indexer/library-passes';
import { LibraryWalker } from '#indexer/library-walker';
import { walkScope } from '#indexer/scope-walk';
import { foldersWrittenBy } from '#indexer/write-changed-entries';
import type { CurrentPriority, Scheduler } from '#scheduler/scheduler';
import type { Scope } from '@prism/catalog';
import { errorMessage } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

export interface IndexerSources extends FolderSyncSources {
  /** Orders every read of the disk. */
  scheduler: Scheduler;
}

/**
 * Keeps the catalog true to the disk.
 * - What it knows of each folder this session is in its folder states. One walker per library
 *   looks at the folders due, first those inside what the window shows, then those of the pass
 *   over every folder under way. Nothing else walks the library's folders.
 * - Folders the window shows are read at once, apart from the walker.
 * - Only what differs from the catalog is written. Reopening a library the catalog already holds
 *   is then a walk of looks at folders' times that writes almost nothing, while its views
 *   already show it.
 * - After that, the watcher keeps the folders read this session up to date.
 */
export class Indexer {
  /** What this session knows of each folder: due, checked, read, or failed. */
  private readonly states = new FolderStates();
  /** Reads one folder at a time from the disk into the catalog. */
  private readonly folderSync: FolderSync;
  /** Looks at the folders due, a few at a time. */
  readonly walker: LibraryWalker;
  /** Each launch's check of every folder, full reads, and the share's return. */
  readonly passes: LibraryPasses;

  constructor(private readonly sources: IndexerSources) {
    this.folderSync = new FolderSync(sources, this.states);
    const { catalog, now, root, scheduler, signal } = sources;
    const { states } = this;
    const storedTimes = (folderId: string) => states.timesOf(folderId);
    this.walker = new LibraryWalker({
      isUnchanged: (folderId, priority) =>
        isUnchanged({ root, scheduler, storedTimes }, folderId, priority),
      read: (folderId, resolving, priority) => this.scheduleRead(folderId, resolving, priority),
      signal,
      states,
    });
    const { walker } = this;
    this.passes = new LibraryPasses({ catalog, now, scheduler, signal, states, walker });
    // A folder whose rows did not reach the catalog is read again when next asked for.
    catalog.onWriteFailed((writes) => this.forget(foldersWrittenBy(writes)));
  }

  /**
   * Calls `listener` with each folder whose contents a read changed for the window, once the
   * change is written to the catalog: the read found other subfolders, read the folder to the end
   * for the first time, or failed.
   */
  onContentsChanged(listener: (folderId: string) => void): () => void {
    return this.folderSync.onContentsChanged(listener);
  }

  /** Calls `listener` whenever a folder read records new or updated `.xmp` sidecars. */
  onSidecarsChanged(listener: () => void): () => void {
    return this.folderSync.onSidecarsChanged(listener);
  }

  /**
   * Reads the folders of `scope` the catalog may have wrong, until done or `signal` aborts: its
   * own folder at once, and the folders inside it ahead of the walker's other folders; see
   * `walkScope`.
   */
  index(scope: Scope, signal: AbortSignal, options: IndexOptions = {}): IndexRun {
    const { catalog, now } = this.sources;
    const { states, walker } = this;
    const readOnShow = (folderId: string, priority: CurrentPriority) =>
      this.readIntoCatalog(folderId, priority);
    return walkScope({ catalog, now, readOnShow, states, walker }, { ...options, scope, signal });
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
