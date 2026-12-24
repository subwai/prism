import {
  type Catalog,
  type CatalogActivity,
  type CatalogEvent,
  type NumberedCatalogEntry,
  outboxFileBeside,
  prepareHostCatalog,
  STANDALONE_ROOT,
  type StandaloneCatalogFiles,
} from '@prism/catalog';
import { Listeners } from '@prism/shared';

const UPDATE_REQUIRED_MESSAGE =
  'This library catalog was created by a newer version of Prism. Update Prism to sync new changes.';

/** Factory that opens a `Catalog` for a standalone per-host catalog file. */
export type HostCatalogConnector = (files: StandaloneCatalogFiles, root: string) => Catalog;

/** Options for opening and managing a per-host standalone catalog file. */
export interface HostCatalogStoreOptions {
  /** Path to this host library's standalone SQLite catalog file. */
  catalogFile: string;
  /** Opens a `Catalog` (threaded in the worker, or in-process in unit tests). */
  connect: HostCatalogConnector;
  /** Called if preparing the catalog upgrades older migrations on disk. */
  onUpgrading?: () => void;
}

/** Emitted whenever the underlying `Catalog` is reopened after a snapshot or catch-up swap. */
export interface CatalogReplacedEvent {
  catalog: Catalog;
  generation: number;
  isReadOnlyNewer: boolean;
}

/**
 * Owns the lifecycle of one standalone per-host catalog file and its active `Catalog` instance.
 *
 * Normal window reads run against the open `Catalog` without blocking. When a snapshot restore or
 * copy-on-write catch-up swaps the catalog file on disk, `replaceFile` briefly pauses new calls,
 * waits for active calls to settle, closes the old `Catalog` handles so the atomic rename succeeds
 * cleanly on every OS, reopens the new file, and notifies views to re-register.
 */
export class HostCatalogStore {
  readonly catalogFile: string;
  readonly #connect: HostCatalogConnector;
  readonly #onUpgrading: (() => void) | undefined;
  readonly #replacedListeners = new Listeners<CatalogReplacedEvent>();
  readonly #viewListeners = new Listeners<{ event: CatalogEvent; generation: number }>();
  readonly #activityListeners = new Listeners();

  #catalog: Catalog;
  #generation = 1;
  #excludedFolders: string[] = [];
  #isReadOnlyNewer = false;
  #unknownMigrations: readonly string[] = [];
  #unsubscribeView: (() => void) | null = null;
  #unsubscribeActivity: (() => void) | null = null;
  #activeReads = 0;
  #drainResolvers: (() => void)[] = [];
  #swapGate: Promise<void> | null = null;
  #closed = false;

  constructor(options: HostCatalogStoreOptions) {
    this.catalogFile = options.catalogFile;
    this.#connect = options.connect;
    this.#onUpgrading = options.onUpgrading;
    this.#catalog = this.#openCatalog(options.onUpgrading);
  }

  /** Current catalog generation, incremented on every reopen/swap. */
  get generation(): number {
    return this.#generation;
  }

  /** Whether the local catalog carries migrations newer than this build understands. */
  get isReadOnlyNewer(): boolean {
    return this.#isReadOnlyNewer;
  }

  /** Unknown migrations present in a `readOnlyNewer` catalog, if any. */
  get unknownMigrations(): readonly string[] {
    return this.#unknownMigrations;
  }

  /** Human-readable update prompt when `isReadOnlyNewer` is true, or `null`. */
  get updateRequiredMessage(): string | null {
    return this.#isReadOnlyNewer ? UPDATE_REQUIRED_MESSAGE : null;
  }

  /** Subscribes to catalog replacements after snapshot restore or catch-up swaps. */
  onCatalogReplaced(listener: (event: CatalogReplacedEvent) => void): () => void {
    return this.#replacedListeners.add(listener);
  }

  /** Subscribes to view rebuild events from whichever `Catalog` is currently active. */
  onViewEvent(listener: (event: { event: CatalogEvent; generation: number }) => void): () => void {
    return this.#viewListeners.add(listener);
  }

  /** Subscribes to catalog busy/activity changes (rebuilding views or tree listing). */
  onActivity(listener: () => void): () => void {
    return this.#activityListeners.add(listener);
  }

  /** Updates the excluded hidden folders on the active catalog and remembers them across swaps. */
  async setExcludedFolders(folders: string[]): Promise<void> {
    this.#excludedFolders = [...folders];
    await this.withCatalog((catalog) => catalog.call('setExcludedFolders', this.#excludedFolders));
  }

  /** Current local catalog activity (`rebuildingViews`, `rebuildingTree`, `details`). */
  activity(): CatalogActivity {
    return this.#catalog.activity();
  }

  /** What the catalog lists at `entryId`, with the number its host gave it, or `null` if nothing. */
  async findEntry(entryId: string): Promise<NumberedCatalogEntry | null> {
    const [entry] = await this.withCatalog((catalog) =>
      catalog.call('numberedEntriesAt', [entryId]),
    );
    return entry ?? null;
  }

  /**
   * Runs `operation` with the currently open `Catalog`, waiting if a file swap is momentarily in
   * flight so window reads never fail mid-swap.
   */
  async withCatalog<Result>(
    operation: (catalog: Catalog, generation: number) => Promise<Result>,
  ): Promise<Result> {
    while (this.#swapGate) {
      await this.#swapGate;
    }
    if (this.#closed) {
      throw new Error('The host catalog is closed.');
    }
    const catalog = this.#catalog;
    const generation = this.#generation;
    this.#activeReads += 1;
    try {
      return await operation(catalog, generation);
    } finally {
      this.#activeReads -= 1;
      if (this.#activeReads === 0 && this.#drainResolvers.length > 0) {
        const resolvers = this.#drainResolvers;
        this.#drainResolvers = [];
        for (const resolve of resolvers) {
          resolve();
        }
      }
    }
  }

  /**
   * Runs `performSwap`, providing a `beforeSwap` hook that pauses new reads, drains in-flight
   * reads, and closes the current `Catalog` right before replacing `catalogFile` on disk. Reopens
   * the catalog unconditionally once `performSwap` finishes.
   */
  async replaceFile<Result>(
    performSwap: (hooks: { beforeSwap: () => Promise<void> }) => Promise<Result>,
  ): Promise<Result> {
    const gate: { release?: () => void } = {};
    let closedForSwap = false;

    const beforeSwap = async (): Promise<void> => {
      if (this.#closed) {
        throw new Error('The host catalog is closed.');
      }
      while (this.#swapGate) {
        await this.#swapGate;
      }
      this.#swapGate = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      await this.#waitForActiveReads();
      await this.#closeActiveCatalog();
      closedForSwap = true;
    };

    try {
      return await performSwap({ beforeSwap });
    } finally {
      if (closedForSwap) {
        try {
          await this.#reopenAfterSwap();
        } finally {
          this.#swapGate = null;
          gate.release?.();
        }
      }
    }
  }

  /**
   * Reopens the catalog after an in-place update (such as the batched-WAL catch-up fallback on
   * filesystems without copy-on-write clones) so readers and views see the committed rows.
   */
  async reopenAfterInPlaceUpdate(): Promise<void> {
    await this.replaceFile(async ({ beforeSwap }) => {
      await beforeSwap();
    });
  }

  /** Saves the stored tree listing before quitting if the catalog is writable. */
  async saveBeforeQuitting(): Promise<void> {
    if (this.#closed || this.#isReadOnlyNewer) {
      return;
    }
    try {
      await this.withCatalog((catalog) => catalog.call('storeTreeListingNow'));
    } catch {
      // Failing to cache the tree listing on quit only means rebuilding it on next launch.
    }
  }

  /** Closes the active catalog and stops emitting events. */
  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    while (this.#swapGate) {
      await this.#swapGate;
    }
    await this.#waitForActiveReads();
    await this.#closeActiveCatalog();
  }

  #waitForActiveReads(): Promise<void> {
    if (this.#activeReads === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.#drainResolvers.push(resolve);
    });
  }

  async #reopenAfterSwap(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#generation += 1;
    this.#catalog = this.#openCatalog(this.#onUpgrading);
    if (this.#excludedFolders.length > 0) {
      await this.#catalog.call('setExcludedFolders', this.#excludedFolders);
    }
    this.#replacedListeners.tell({
      catalog: this.#catalog,
      generation: this.#generation,
      isReadOnlyNewer: this.#isReadOnlyNewer,
    });
  }

  #openCatalog(onUpgrading?: () => void): Catalog {
    const prepared = prepareHostCatalog(this.catalogFile, onUpgrading);
    if (prepared.kind === 'readOnlyNewer') {
      this.#isReadOnlyNewer = true;
      this.#unknownMigrations = prepared.unknownMigrations;
    } else {
      this.#isReadOnlyNewer = false;
      this.#unknownMigrations = [];
    }
    const generation = this.#generation;
    // The outbox beside the catalog keeps this Mac's edits until the host's catalog holds them.
    const outbox = { file: outboxFileBeside(this.catalogFile) };
    const catalog = this.#connect({ ...prepared.files, outbox }, STANDALONE_ROOT);
    this.#unsubscribeView = catalog.onEvent((event) => {
      this.#viewListeners.tell({ event, generation });
    });
    this.#unsubscribeActivity = catalog.onActivity(() => {
      this.#activityListeners.tell();
    });
    return catalog;
  }

  async #closeActiveCatalog(): Promise<void> {
    this.#unsubscribeView?.();
    this.#unsubscribeView = null;
    this.#unsubscribeActivity?.();
    this.#unsubscribeActivity = null;
    await this.#catalog.close();
  }
}
