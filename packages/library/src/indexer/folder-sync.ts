import {
  type DirectoryReaderOption,
  type FolderReader,
  readFolder,
  readFolderNative,
} from '#disk/read-folder';
import type { Share } from '#disk/share/share';
import { ShareOfflineError } from '#disk/share/share-offline-error';
import type { FolderStates } from '#indexer/folder-states';
import type { FolderRead } from '#indexer/index-run';
import { diffSidecars, pairSidecars } from '#indexer/pair-sidecars';
import { type EntriesRead, writeChangedEntries } from '#indexer/write-changed-entries';
import type {
  Catalog,
  CatalogEntry,
  CatalogWrite,
  FolderTimes,
  SidecarMetadata,
} from '@prism/catalog';
import { depthOf, errorMessage, Listeners, type ReadError } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';

// Only a folder linked inside itself goes this deep; symbolic links are skipped already.
const MAX_DEPTH = 1024;
const TOO_DEEP = 'Directory nesting exceeds the scan depth limit.';

export interface FolderSyncSources {
  /** The canonical path of the folder opened. */
  root: string;
  catalog: Catalog;
  /** Finds an entry on disk, checking it is inside `root`. */
  resolve: (entryId: string) => Promise<string>;
  /** Stops every read, as the folder closes. */
  signal: AbortSignal;
  /**
   * Whether the library's folder can be reached. A read checks it before it removes anything or
   * records a failure as the folder's own, so nothing is lost from a folder whose volume went
   * offline.
   */
  share: Share;
  /** The time now, which the catalog notes each folder was read at; tests set it. */
  now: () => number;
  /** Which folder reader lists each folder from disk; defaults to `'node'`. */
  directoryReader?: DirectoryReaderOption;
  /**
   * When true (a host configured with an identity check), verifies the share before trusting a
   * root read or the session's first folder read so a wrong folder at the library path is never
   * indexed.
   */
  verifyIdentityBeforeRead?: boolean;
}

/** Resolves the configured folder reader, keeping the module binding for test mocks. */
function folderReaderOf(option: DirectoryReaderOption): FolderReader {
  if (typeof option === 'function') {
    return option;
  }
  return option === 'native' ? readFolderNative : readFolder;
}

/** The folder a read is of, and when it began. */
interface ReadStart {
  folderId: string;
  /** When the read began, which the catalog notes as the folder's read time. */
  readMs: number;
}

/** What the catalog had of a folder before a read of it. */
interface CatalogBefore {
  /** The folder's entries, by ID. The read takes out each one it lists. */
  known: Map<string, CatalogEntry>;
  /** Existing `'sidecar'` rows recorded for entries in the folder. */
  sidecars: SidecarMetadata[];
  /** The IDs of its subfolders. */
  subfolders: Set<string>;
  /** Whether the catalog had read the folder to the end before. */
  isIndexed: boolean;
}

/**
 * Reads one folder at a time from the disk into the catalog, for the `Indexer`. It also keeps
 * track of each folder's last write, which the window's reads wait for, and reports folders
 * whose contents a read changed.
 */
export class FolderSync {
  readonly #contentsChangedListeners = new Listeners<string>();
  readonly #sidecarsChangedListeners = new Listeners();
  /**
   * The number of the last write of each folder's rows. The window's reads of a folder wait for
   * it, because the catalog's reader only sees what has been written.
   */
  readonly #lastWriteOf = new Map<string, number>();

  constructor(
    private readonly sources: FolderSyncSources,
    /** What the indexer knows of each folder this session; the `Indexer`'s. */
    private readonly states: FolderStates,
  ) {}

  /**
   * Calls `listener` with each folder whose contents a read changed; see
   * `Indexer.onContentsChanged`.
   */
  onContentsChanged(listener: (folderId: string) => void): () => void {
    return this.#contentsChangedListeners.add(listener);
  }

  /** Calls `listener` whenever a folder read records new or updated `.xmp` sidecars. */
  onSidecarsChanged(listener: () => void): () => void {
    return this.#sidecarsChangedListeners.add(listener);
  }

  /** Settles once the rows of `folderId` written so far are in the catalog. */
  waitForWrites(folderId: string): Promise<void> {
    return this.sources.catalog.committed(this.#lastWriteOf.get(folderId) ?? 0);
  }

  /**
   * Reads `folderId` from the disk and writes what differs to the catalog. `resolving` finds the
   * folder on disk with its links resolved, for a folder that may have changed.
   */
  async readFromDisk(folderId: string, resolving: boolean): Promise<FolderRead> {
    // Noted before reading, so anything that changes after this moment is left to the next read.
    const start = { folderId, readMs: this.sources.now() };
    if (depthOf(folderId) > MAX_DEPTH) {
      return this.#recordFailure(start, { errors: [], subfolders: [] }, new Error(TOO_DEEP));
    }
    if (
      this.sources.verifyIdentityBeforeRead &&
      (folderId === '.' || !this.sources.share.hasChecked) &&
      !(await this.sources.share.isVolumeThere())
    ) {
      throw new ShareOfflineError();
    }
    const before = await this.#catalogBefore(folderId);
    const read = await this.#readEntries(folderId, resolving, before.known);
    switch (read.outcome.kind) {
      case 'failed': {
        return this.#handleFailure(start, read, read.outcome.error);
      }
      default: {
        return this.#finishRead(start, before, { ...read, times: read.outcome.times });
      }
    }
  }

  /** What the catalog has of `folderId` now, before the read. */
  async #catalogBefore(folderId: string): Promise<CatalogBefore> {
    const { entries, isIndexed, sidecars } = await this.sources.catalog.call(
      'folderBeforeRead',
      folderId,
    );
    const known = new Map(entries.map((entry) => [entry.id, entry]));
    const subfolders = new Set(
      [...known.values()].filter((entry) => entry.kind === 'directory').map((entry) => entry.id),
    );
    return { isIndexed, known, sidecars, subfolders };
  }

  /** Reads the entries of `folderId` from the disk, writing the ones that differ from `known`. */
  #readEntries(folderId: string, resolving: boolean, known: Map<string, CatalogEntry>) {
    const { directoryReader = 'node', resolve, root, signal } = this.sources;
    const reader = folderReaderOf(directoryReader);
    const parts = reader(root, folderId, {
      resolve: resolving ? resolve : (id) => Promise.resolve(fileOfEntry(root, id)),
      signal,
    });
    return writeChangedEntries(parts, known, (listed) =>
      this.#write(folderId, { entries: listed, kind: 'list' }),
    );
  }

  /**
   * Handles a read that failed partway. Nothing at the folder, or a folder that does not answer,
   * may only mean the volume went away. Then the folder stays as the catalog has it, and the
   * scheduler has the read wait until the volume is back. Any other failure is the folder's own.
   */
  async #handleFailure(start: ReadStart, found: EntriesRead, error: unknown): Promise<FolderRead> {
    this.sources.signal.throwIfAborted();
    if (await this.sources.share.failedOffline(error)) {
      throw new ShareOfflineError();
    }
    return this.#recordFailure(start, found, error);
  }

  /**
   * Records that the read failed with `error`, and returns the failed read with what it `found`
   * before failing.
   */
  #recordFailure(
    { folderId, readMs }: ReadStart,
    found: { errors: ReadError[]; subfolders: string[] },
    error: unknown,
  ): FolderRead {
    const message = errorMessage(error);
    // IDs are paths relative to the root, so they say where a folder that fails is.
    const errors = [...found.errors, { entryId: folderId, message, path: folderId }];
    const read = {
      error: message,
      errors,
      missing: isNotFoundOrNotAFolder(error),
      subfolders: found.subfolders,
    };
    // Reported when it starts failing, or fails differently, so the window lists it again.
    if (this.states.failureOf(folderId)?.error !== message) {
      this.#reportContentsChanged(folderId);
    }
    this.states.markFailed(folderId, read);
    this.#write(folderId, { folderId, kind: 'folder-times', readMs, times: null });
    return read;
  }

  /**
   * Finishes a read that got to the end. Unless the folder changed during the read, what the
   * catalog has that the read did not list is removed, and the folder is marked as read with its
   * folder times. The window is told if the folder's subfolders changed.
   */
  async #finishRead(
    start: ReadStart,
    before: CatalogBefore,
    read: EntriesRead & { times: FolderTimes | null },
  ): Promise<FolderRead> {
    const { folderId } = start;
    // If the folder changed again while we read it, this read is incomplete, so the next read
    // finishes the job.
    const complete = !this.states.wasForgottenDuringRead(folderId);
    // A read that finds less than the catalog has may come from a volume that went away during the
    // read, or from the empty folder an unmounted volume leaves behind.
    if (complete && before.known.size > 0 && !(await this.sources.share.isVolumeThere())) {
      throw new ShareOfflineError();
    }
    const wasFailed = this.states.clearFailure(folderId);
    if (complete) {
      this.#markRead(start, before.known, read.times);
      this.#syncSidecars(folderId, before, read);
    }
    // The subfolders differ from the ones the catalog had: there is one it did not have, or,
    // once the read is complete, there are fewer.
    const contentsChanged =
      read.subfolders.some((id) => !before.subfolders.has(id)) ||
      (complete && read.subfolders.length !== before.subfolders.size);
    if (contentsChanged || wasFailed || (complete && !before.isIndexed)) {
      this.#reportContentsChanged(folderId);
    }
    return { error: null, errors: read.errors, missing: false, subfolders: read.subfolders };
  }

  /** Pairs `.xmp` sidecars collected during the folder read and writes only what changed. */
  #syncSidecars(folderId: string, before: CatalogBefore, read: EntriesRead): void {
    const paired = pairSidecars(read.photos, read.sidecars);
    const { cleared, upserts } = diffSidecars(
      before.sidecars,
      paired,
      new Set(before.known.keys()),
    );
    if (upserts.length > 0) {
      this.#write(folderId, { kind: 'upsertSidecars', sidecars: upserts });
      this.#sidecarsChangedListeners.tell();
    }
    if (cleared.length > 0 && !read.hasUnreadableSidecar) {
      this.#write(folderId, { ids: cleared, kind: 'clearSidecars' });
    }
  }

  /**
   * Writes a complete read: removes what the catalog has that the read did not list
   * (`unlisted`), and marks the folder as read to the end, with its folder times.
   */
  #markRead(
    { folderId, readMs }: ReadStart,
    unlisted: Map<string, CatalogEntry>,
    times: FolderTimes | null,
  ) {
    if (unlisted.size > 0) {
      this.#write(folderId, { ids: [...unlisted.keys()], kind: 'remove' });
    }
    this.#write(folderId, { folderId, kind: 'markIndexed' });
    this.#write(folderId, { folderId, kind: 'folder-times', readMs, times });
    this.states.markRead(folderId, times, readMs);
  }

  /** Hands the catalog a write of the rows of `folderId`. */
  #write(folderId: string, write: CatalogWrite) {
    this.#lastWriteOf.set(folderId, this.sources.catalog.write(write));
  }

  /**
   * Reports `folderId` to the listeners once its rows are committed, because the window then
   * reads its contents and subfolders again from the catalog's reader.
   */
  #reportContentsChanged(folderId: string) {
    this.waitForWrites(folderId).then(() => {
      this.#contentsChangedListeners.tell(folderId);
    });
  }
}
