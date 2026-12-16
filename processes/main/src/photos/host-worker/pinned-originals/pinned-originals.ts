import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
import { copiesFolderBeside } from '#photos/host-worker/pinned-originals/copies-folder';
import { DONE, type DownloadsEnd } from '#photos/host-worker/pinned-originals/download-files';
import { folderReader } from '#photos/host-worker/pinned-originals/folder-walk';
import { HeldCopies } from '#photos/host-worker/pinned-originals/held-copies';
import {
  countAllPinned,
  countChangedFolders,
  downloadMissing,
  needsFullPassAfter,
  type PassContext,
  type PassScope,
} from '#photos/host-worker/pinned-originals/pass-steps';
import {
  pinListFileBeside,
  readPinList,
  writePinList,
} from '#photos/host-worker/pinned-originals/pin-list';
import {
  countsOfOneCopy,
  countsOfOneDownload,
  hasEverything,
  sumOfCounts,
} from '#photos/host-worker/pinned-originals/pinned-counts';
import type { SettledAdd } from '@prism/catalog';
import {
  debug,
  errorMessage,
  Listeners,
  OneAfterAnother,
  type PinnedCounts,
  pinnedFolderHolding,
  type PinnedOriginalsActivity,
  type PinnedWait,
  RepeatingRun,
  withFolderPinned,
} from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';

const log = debug('host-worker:pinned');

/** How long to wait before trying again after downloads stopped, if nothing wakes them sooner. */
const RETRY_DELAY_MS = 5 * 60_000;

export interface PinnedOriginalsOptions {
  catalogStore: HostCatalogStore;
  /** Where the library's catalog is; the pins and the copies are kept beside it. */
  catalogFile: string;
  /** The worker's connection to the host, or `null` while it is offline. */
  getClient: () => SyncTransportClient | null;
  /** How many bytes are free on the disk holding a folder; see `freeBytesOnDisk`. */
  freeBytes: (folder: string) => Promise<number>;
  retryDelayMs?: number;
}

/**
 * Keeps copies of the originals in a host library's pinned folders on this Mac, as a read-only
 * cache that shows when no host can be reached. In the background it goes through the pinned
 * folders, a folder at a time: first counting what they hold and deleting copies they no longer
 * hold, then downloading what is missing or changed. A full pass runs as the library opens, when a
 * pin changes and when folders change or files go; after other catalog changes, it goes through
 * only the folders whose photos changed, so the work grows with what changed, not with the
 * library. Nothing the window shows waits on it.
 */
export class PinnedOriginals {
  readonly #options: PinnedOriginalsOptions;
  readonly #copiesFolder: string;
  readonly #pinListFile: string;
  readonly #listeners = new Listeners();
  /** The copies held, to open or convert one. */
  readonly copies: HeldCopies;
  readonly #passes = new RepeatingRun(
    (signal) => this.#pass(signal).finally(() => this.#setPhase('idle')),
    (error) => log('pinned pass stopped: %s', errorMessage(error)),
  );
  /** Saves pin changes in the order they are made. */
  readonly #pinChanges = new OneAfterAnother();
  #folders: string[] = [];
  #counts: PinnedCounts | null = null;
  #phase: PinnedOriginalsActivity['phase'] = 'idle';
  #wait: PinnedWait | null = null;
  /**
   * Whether the next pass must go through every pinned folder: until a pass has gone through
   * them all and downloaded everything, a change to one folder can't be counted on its own.
   */
  #needsFullPass = true;
  /** The catalog's change number when the last complete pass began. */
  #passedChangeNumber = 0;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PinnedOriginalsOptions) {
    this.#options = options;
    this.#copiesFolder = copiesFolderBeside(options.catalogFile);
    this.#pinListFile = pinListFileBeside(options.catalogFile);
    this.copies = new HeldCopies({
      catalogStore: options.catalogStore,
      copiesFolder: this.#copiesFolder,
      pinnedFolders: () => this.#folders,
    });
  }

  /** Reads which folders are pinned, and starts the first pass. */
  async start(): Promise<void> {
    this.#folders = await readPinList(this.#pinListFile);
    this.#listeners.tell();
    this.wake();
  }

  /** What the window shows of the pinned originals. */
  activity(): PinnedOriginalsActivity {
    return { counts: this.#counts, folders: this.#folders, phase: this.#phase, wait: this.#wait };
  }

  onChange(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /**
   * Pins `folderId` or unpins it, saves the pins, and goes through the folders again. Returns the
   * pinned folders now.
   */
  setFolderPinned(folderId: string, isPinned: boolean): Promise<string[]> {
    return this.#pinChanges.run(async () => {
      const folders = withFolderPinned(this.#folders, folderId, isPinned);
      await writePinList(this.#pinListFile, folders);
      this.#folders = folders;
      this.#counts = null;
      this.#needsFullPass = true;
      // A pass under way may be downloading what is no longer pinned.
      this.#passes.interrupt();
      this.#listeners.tell();
      this.wake();
      return folders;
    });
  }

  /** After the catalog caught up with the host: brings the copies up to date with it. */
  catalogUpdated(update: CatalogSyncUpdate): void {
    this.#needsFullPass ||= needsFullPassAfter(update);
    this.wake();
  }

  /** The host is back: downloads that waited for it go on. */
  hostOnline(): void {
    if (this.#wait !== null) {
      this.wake();
    }
  }

  /** Stops the pass under way while background work is paused, and goes on once it isn't. */
  setPaused(paused: boolean): void {
    this.#passes.setPaused(paused);
  }

  /** Goes through the pinned folders soon, unless a pass under way will. */
  wake(): void {
    this.#passes.ask();
  }

  /**
   * Keeps the file this Mac added and the primary host has filed as the copy of its original, if
   * its folder is pinned. Returns whether it did; if not, the caller deletes it.
   */
  async keepAddedFile(add: SettledAdd): Promise<boolean> {
    const isKept = await this.copies.moveInAddedFile(add);
    if (isKept) {
      this.#addToCounts(countsOfOneCopy(add.size));
    }
    return isKept;
  }

  /** Waits for the pass under way, if any; for tests. */
  async whenIdle(): Promise<void> {
    await this.#passes.underWay;
  }

  close(): void {
    this.#passes.close();
    clearTimeout(this.#retryTimer);
  }

  /** One pass: count and tidy the folders it covers, then download what they lack. */
  async #pass(signal: AbortSignal): Promise<void> {
    clearTimeout(this.#retryTimer);
    const startedAt =
      (await this.#options.catalogStore.withCatalog((catalog) => catalog.call('catalogMeta')))
        ?.changeNumber ?? 0;
    const scope = await this.#scopeOfPass();
    const pass = this.#passContext(signal);
    this.#needsFullPass = true;
    this.#setPhase('counting');
    await this.#count(pass, scope);
    let end = DONE;
    if (!hasEverything(this.#counts)) {
      this.#setPhase('downloading');
      end = await downloadMissing(pass, scope);
    }
    signal.throwIfAborted();
    this.#finishPass(end, startedAt);
  }

  async #scopeOfPass(): Promise<PassScope> {
    if (this.#needsFullPass || this.#counts === null) {
      return { kind: 'everything' };
    }
    const changed = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('foldersWithMediaChangedSince', this.#passedChangeNumber),
    );
    return {
      folders: changed.filter((folder) => pinnedFolderHolding(this.#folders, folder) !== null),
      kind: 'changed',
    };
  }

  #passContext(signal: AbortSignal): PassContext {
    const { catalogStore, freeBytes, getClient } = this.#options;
    return {
      copiesFolder: this.#copiesFolder,
      freeBytes,
      getClient,
      onDownloaded: (file) => this.#addToCounts(countsOfOneDownload(file.size)),
      pinned: this.#folders,
      read: folderReader(catalogStore, this.#copiesFolder),
      signal,
    };
  }

  /** Counts afresh for a full pass, and adds what changed for a pass of changed folders. */
  async #count(pass: PassContext, scope: PassScope): Promise<void> {
    switch (scope.kind) {
      case 'everything': {
        this.#counts = await countAllPinned(pass);
        this.#listeners.tell();
        break;
      }
      case 'changed': {
        this.#addToCounts(await countChangedFolders(pass, scope.folders));
        break;
      }
      default: {
        scope satisfies never;
      }
    }
  }

  /**
   * Records how the pass ended. Once everything is here, the next pass may visit only what
   * changed since this one began; when downloads stopped, they are tried again a while later.
   */
  #finishPass(end: DownloadsEnd, startedAt: number): void {
    switch (end.kind) {
      case 'done': {
        this.#setWait(null);
        this.#needsFullPass = false;
        this.#passedChangeNumber = startedAt;
        break;
      }
      case 'skipped-some': {
        // Tried again once the catalog next catches up, which brings what changed on the host.
        this.#setWait(null);
        break;
      }
      case 'stopped': {
        this.#setWait(end.wait);
        this.#retryTimer = setTimeout(
          () => this.wake(),
          this.#options.retryDelayMs ?? RETRY_DELAY_MS,
        );
        this.#retryTimer.unref();
        break;
      }
      default: {
        end satisfies never;
      }
    }
  }

  /** Adds `change` to the counts, unless they are being counted afresh. */
  #addToCounts(change: PinnedCounts): void {
    if (this.#counts) {
      this.#counts = sumOfCounts(this.#counts, change);
      this.#listeners.tell();
    }
  }

  #setPhase(phase: PinnedOriginalsActivity['phase']): void {
    if (this.#phase !== phase) {
      this.#phase = phase;
      this.#listeners.tell();
    }
  }

  #setWait(wait: PinnedWait | null): void {
    this.#wait = wait;
    this.#listeners.tell();
  }
}
