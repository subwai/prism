import { catalogPointOf } from '#photos/host-worker/catalog-point';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
import { copiesFolderBeside } from '#photos/host-worker/pinned-originals/copies-folder';
import type { DownloadsEnd } from '#photos/host-worker/pinned-originals/download-files';
import { folderReader } from '#photos/host-worker/pinned-originals/folder-walk';
import { HeldCopies } from '#photos/host-worker/pinned-originals/held-copies';
import {
  countPinned,
  downloadUnfinished,
  moveRenamedCopies,
  type PassContext,
} from '#photos/host-worker/pinned-originals/pass-steps';
import { hasLostPins, PinnedProgress } from '#photos/host-worker/pinned-originals/pinned-progress';
import {
  readSavedPins,
  savedPinsFileBeside,
  writeSavedPins,
} from '#photos/host-worker/pinned-originals/saved-pins';
import type { SettledAdd } from '@prism/catalog';
import {
  debug,
  errorMessage,
  joinEntryId,
  Listeners,
  OneAfterAnother,
  parentIdOf,
  type PinnedOriginalsActivity,
  type PinnedWait,
  RepeatingRun,
  withFolderPinned,
} from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';

const log = debug('host-worker:pinned');

type CatchUpUpdate = Extract<CatalogSyncUpdate, { kind: 'catchUp' }>;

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
 * cache that shows when no host can be reached. In the background a pass counts what the folders
 * hold, deleting copies they no longer hold, and downloads what is missing or changed. It looks
 * only at the folders that may have changed since the last pass, and saves how far it got.
 */
export class PinnedOriginals {
  readonly #options: PinnedOriginalsOptions;
  readonly #copiesFolder: string;
  readonly #savedFile: string;
  readonly #listeners = new Listeners();
  /** The copies held, to open or convert one. */
  readonly copies: HeldCopies;
  readonly #passes = new RepeatingRun(
    (signal) => this.#pass(signal).finally(() => this.#setPhase('idle')),
    (error) => log('pinned pass stopped: %s', errorMessage(error)),
  );
  /** Saves the pins and the progress in the order they change. */
  readonly #saves = new OneAfterAnother();
  readonly #progress = new PinnedProgress();
  #folders: string[] = [];
  #isStarted = false;
  #phase: PinnedOriginalsActivity['phase'] = 'idle';
  #wait: PinnedWait | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PinnedOriginalsOptions) {
    this.#options = options;
    this.#copiesFolder = copiesFolderBeside(options.catalogFile);
    this.#savedFile = savedPinsFileBeside(options.catalogFile);
    this.copies = new HeldCopies({
      catalogStore: options.catalogStore,
      copiesFolder: this.#copiesFolder,
      pinnedFolders: () => this.#folders,
    });
  }

  /** Reads the pinned folders and how far their copies got, and starts the first pass. */
  async start(): Promise<void> {
    await this.#saves.run(async () => {
      const saved = await readSavedPins(this.#savedFile);
      this.#folders = saved.folders;
      this.#progress.restore(saved.progress, await catalogPointOf(this.#options.catalogStore));
    });
    this.#isStarted = true;
    this.#listeners.tell();
    this.wake();
  }

  /** What the window shows of the pinned originals. */
  activity(): PinnedOriginalsActivity {
    const { counts } = this.#progress;
    return { counts, folders: this.#folders, phase: this.#phase, wait: this.#wait };
  }

  onChange(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /**
   * Pins `folderId` or unpins it, saves the pins, and goes through the folders again. Returns the
   * pinned folders now.
   */
  setFolderPinned(folderId: string, isPinned: boolean): Promise<string[]> {
    return this.#saves.run(async () => {
      this.#folders = withFolderPinned(this.#folders, folderId, isPinned);
      this.#progress.forgetCounts();
      await this.#saveNow();
      // A pass under way may be downloading what is no longer pinned.
      this.#passes.interrupt();
      this.#listeners.tell();
      this.wake();
      return this.#folders;
    });
  }

  /**
   * After the catalog caught up with the host: notes the pinned folders that photos left, which
   * the next pass looks at with those whose photos changed. A new catalog takes a look at all.
   */
  catalogUpdated(update: CatalogSyncUpdate): void {
    switch (update.kind) {
      case 'snapshot': {
        this.#progress.forgetChecks();
        this.wake();
        break;
      }
      case 'catchUp': {
        this.#noteCatchUp(update);
        break;
      }
      default: {
        update satisfies never;
      }
    }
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
    if (this.#isStarted) {
      this.#passes.ask();
    }
  }

  /**
   * Keeps the file this Mac added and the primary host has filed as the copy of its original, if
   * its folder is pinned. Returns whether it did; if not, the caller deletes it.
   */
  async keepAddedFile(add: SettledAdd): Promise<boolean> {
    const isKept = await this.copies.moveInAddedFile(add);
    if (isKept) {
      this.#progress.addedCopy(joinEntryId(add.folderPath, add.name), add.size);
      this.#listeners.tell();
    }
    return isKept;
  }

  /** Waits for the pass under way, if any, and for what it saves; for tests. */
  async whenIdle(): Promise<void> {
    // A catch-up being noted starts its pass once saved.
    await this.#saves.run(() => Promise.resolve());
    await this.#passes.underWay;
    await this.#saves.run(() => Promise.resolve());
  }

  /** Stops the pass under way and saves how far it got. */
  async close(): Promise<void> {
    this.#passes.close();
    clearTimeout(this.#retryTimer);
    await this.whenIdle();
  }

  /** One pass: count and tidy the folders it covers, then download what they lack. */
  async #pass(signal: AbortSignal): Promise<void> {
    clearTimeout(this.#retryTimer);
    const { catalogStore } = this.#options;
    const catalog = await catalogPointOf(catalogStore);
    const checked = this.#progress.checkedFor(catalog.epoch);
    // Until the count is done, nothing saved says how far it got, and the next pass counts all.
    this.#progress.forgetChecks();
    try {
      await this.#saves.run(() => this.#saveNow());
      const pass = this.#passContext(signal);
      this.#setPhase('counting');
      await moveRenamedCopies(pass, this.#progress);
      await countPinned({ catalog, catalogStore, checked, pass, progress: this.#progress });
      await this.#saves.run(() => this.#saveNow());
      this.#listeners.tell();
      if (this.#progress.unfinishedFolders().length > 0) {
        this.#setPhase('downloading');
      }
      const end = await downloadUnfinished(pass, this.#progress);
      signal.throwIfAborted();
      this.#finishPass(end);
    } finally {
      await this.#saves.run(() => this.#saveNow());
    }
  }

  /**
   * Notes the folders a catch-up vacated or renamed inside the pins, for the next pass, and then
   * starts it. A pinned folder renamed or removed on the host leaves its pin on nothing, which
   * takes a look at every pinned folder.
   */
  #noteCatchUp(update: CatchUpUpdate): void {
    const mayHaveLostPins = this.#progress.noteCatchUp(update, this.#folders);
    const { catalogStore } = this.#options;
    this.#saves
      .run(async () => {
        try {
          if (mayHaveLostPins && (await hasLostPins(catalogStore, this.#folders))) {
            this.#progress.forgetChecks();
          }
          this.#progress.sawChangesUpTo((await catalogPointOf(catalogStore)).changeNumber);
          await this.#saveNow();
        } finally {
          this.wake();
        }
      })
      .catch((error: unknown) => log('pinned progress unsaved: %s', errorMessage(error)));
  }

  #passContext(signal: AbortSignal): PassContext {
    const { catalogStore, freeBytes, getClient } = this.#options;
    return {
      copiesFolder: this.#copiesFolder,
      freeBytes,
      getClient,
      onDownloaded: (file) => {
        this.#progress.downloaded(parentIdOf(file.id), file.size);
        this.#listeners.tell();
      },
      pinned: this.#folders,
      read: folderReader(catalogStore, this.#copiesFolder),
      signal,
    };
  }

  /**
   * Records how the pass ended. Downloads that stopped are tried again a while later; files the
   * host couldn't send, once the catalog next catches up, which brings what changed on the host;
   * folders that changed since they were counted, at once.
   */
  #finishPass(end: DownloadsEnd): void {
    this.#wait = end.kind === 'stopped' ? end.wait : null;
    this.#listeners.tell();
    if (this.#progress.foldersToRevisit().length > 0) {
      this.wake();
    }
    if (end.kind === 'stopped') {
      const delay = this.#options.retryDelayMs ?? RETRY_DELAY_MS;
      this.#retryTimer = setTimeout(() => this.wake(), delay);
      this.#retryTimer.unref();
    }
  }

  /** Saves the pins, and the progress if it is known. */
  async #saveNow(): Promise<void> {
    const progress = this.#progress.toSave();
    await writeSavedPins(this.#savedFile, { folders: this.#folders, progress });
  }

  #setPhase(phase: PinnedOriginalsActivity['phase']): void {
    if (this.#phase !== phase) {
      this.#phase = phase;
      this.#listeners.tell();
    }
  }
}
