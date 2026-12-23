import { type CatalogLookupConnection, closeCatalogLookup } from '#database/open';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import {
  type HostLibraryRuntimeOptions,
  type OpenedHostLibraryResources,
  openHostLibraryResources,
} from '#library/host-library-setup';
import { closeHostPrimary, type HostPrimary } from '#library/host-primary';
import type { HostMediaPass } from '#library/media-pass';
import type { HostPreviewCache } from '#library/preview-cache';
import { packedThumbnailProgress } from '#library/thumbnails/packed-thumbnail-progress';
import type { ThumbnailMaker } from '#library/thumbnails/thumbnail-maker';
import { describeAndRecordWatcherChanges } from '#operations/outside-watcher';
import {
  findCatalogEntriesByNumbers,
  findCatalogEntryByNumber,
  type HostCatalogEntryRecord,
} from '#repositories/catalog-entries';
import type { SnapshotManager } from '#snapshots/snapshot-manager';
import type { CatalogMeta } from '@prism/catalog';
import { type PathChanges, type PhotoLibrary, watchFolder } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';
import { debug, errorMessage, OneAfterAnother } from '@prism/shared';
import type { HostActivity } from '@prism/sync';

const log = debug('host:library');

/**
 * Owns the live library runtime inside Prism Host: standalone catalog (`views: false`),
 * native-walk `PhotoLibrary` with volume-identity guard, single-pass packed thumbnails, scheduled
 * zstd snapshots, bounded previews, live NDJSON change/activity notifications, and on a primary
 * host the uploads waiting to be filed and the notes it applies.
 */
export class HostLibraryRuntime {
  readonly catalogFile: string;
  readonly library: PhotoLibrary;
  readonly libraryId: string;
  readonly libraryRootPath: string;
  readonly mediaPass: HostMediaPass;
  readonly migrations: readonly string[];
  readonly packedStore: PackedThumbnailStore;
  readonly previewCache: HostPreviewCache;
  readonly snapshots: SnapshotManager;
  readonly thumbnailMaker: ThumbnailMaker;
  /** What only a primary has: its uploads, notes and operation log; `null` on any other host. */
  readonly primary: HostPrimary | null;

  readonly #events: HostEventBroadcaster;
  readonly #lookupDb: CatalogLookupConnection;
  readonly #nowMs: () => number;
  readonly #unsubscribe: (() => void)[] = [];
  readonly #watcherQueue = new OneAfterAnother();
  readonly #changeCheckQueue = new OneAfterAnother();

  #catalogMeta: CatalogMeta | null;
  #pendingStructuralChange = false;
  #initialCheckDone: Promise<void> = Promise.resolve();
  #closed = false;

  private constructor(resources: OpenedHostLibraryResources) {
    this.catalogFile = resources.catalogFile;
    this.library = resources.library;
    this.libraryId = resources.libraryId;
    this.libraryRootPath = resources.libraryRootPath;
    this.mediaPass = resources.mediaPass;
    this.migrations = resources.migrations;
    this.packedStore = resources.packedStore;
    this.previewCache = resources.previewCache;
    this.snapshots = resources.snapshots;
    this.thumbnailMaker = resources.thumbnailMaker;
    this.primary = resources.primary;
    this.#events = resources.events;
    this.#lookupDb = resources.lookupDb;
    this.#nowMs = resources.nowMs;
    this.#catalogMeta = resources.initialMeta;

    this.#wireEvents();
  }

  /** Opens and starts the full read-only library runtime for `options.libraryRootPath`. */
  static async open(options: HostLibraryRuntimeOptions): Promise<HostLibraryRuntime> {
    let runtimeRef: HostLibraryRuntime | null = null;
    const resources = await openHostLibraryResources(options, {
      onActivityChanged: () => runtimeRef?.emitActivity(),
      onDetailsWritten: () => runtimeRef?.scheduleCatalogChangeCheck(false),
      onLibraryWritten: () => runtimeRef?.scheduleCatalogChangeCheck(true),
    });
    const runtime = new HostLibraryRuntime(resources);
    runtimeRef = runtime;
    await runtime.#startBackgroundWork();
    return runtime;
  }

  get catalogEpoch(): string | null {
    return this.#catalogMeta?.epoch ?? null;
  }

  get latestChangeNumber(): number {
    return this.#catalogMeta?.changeNumber ?? 0;
  }

  get isOnline(): boolean {
    return this.library.share.state === 'online';
  }

  async checkOnline(): Promise<boolean> {
    return (await this.library.share.check()) === 'online';
  }

  async readCatalogMeta(): Promise<CatalogMeta | null> {
    const meta = await this.library.catalog.call('catalogMeta');
    if (meta) {
      this.#catalogMeta = meta;
    }
    return meta;
  }

  findEntryByNumber(entryNumber: number): HostCatalogEntryRecord | null {
    return this.#closed ? null : findCatalogEntryByNumber(this.#lookupDb, entryNumber);
  }

  findEntriesByNumbers(entryNumbers: readonly number[]): Map<number, HostCatalogEntryRecord> {
    return this.#closed ? new Map() : findCatalogEntriesByNumbers(this.#lookupDb, entryNumbers);
  }

  /** Builds the current `HostActivity` snapshot for `/api/v1/activity` and `/api/v1/events`. */
  currentActivity(): HostActivity {
    const activity = this.library.activity.current();
    const packedThumbnails = this.#closed
      ? null
      : packedThumbnailProgress(this.packedStore, activity.details);
    return {
      connectedClients: this.#events.connectedClients,
      details: activity.details,
      jobs: activity.jobs,
      lastCheck: activity.lastCheck,
      offline: activity.offline,
      packedThumbnails,
      snapshotBuilding: this.snapshots.isBuilding,
      updatedMs: this.#nowMs(),
      waitingForLaunchCheck: activity.waitingForLaunchCheck,
      walk: activity.walk,
    };
  }

  emitActivity(): void {
    if (!this.#closed) {
      this.#events.notifyActivity(this.currentActivity());
    }
  }

  /** Waits for the initial folder check, queued catalog writes, and background media pass. */
  async waitUntilReady(): Promise<void> {
    await this.#initialCheckDone;
    await this.library.catalog.committed();
    await this.mediaPass.whenIdle();
    await this.library.catalog.committed();
    await this.readCatalogMeta();
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    if (this.primary) {
      await closeHostPrimary(this.primary);
    }
    for (const stop of this.#unsubscribe.splice(0)) {
      stop();
    }
    this.previewCache.clear();
    await this.snapshots.close().catch(() => null);
    await this.library.close().catch(() => null);
    closeCatalogLookup(this.#lookupDb);
    await this.packedStore.close().catch(() => null);
  }

  #wireEvents(): void {
    this.#unsubscribe.push(
      this.library.onFoldersChanged(() => {
        this.mediaPass.wake();
        this.scheduleCatalogChangeCheck(true);
      }),
      this.library.activity.onChange(() => {
        this.emitActivity();
        this.scheduleCatalogChangeCheck(false);
      }),
      this.library.share.onChange((state) => {
        const online = state === 'online';
        this.#events.notifyLibraryStatus({ libraryId: this.libraryId, online });
        this.emitActivity();
        if (online) {
          this.mediaPass.wake();
        }
      }),
      this.library.onDetailsForgotten(() => {
        this.mediaPass.wake();
      }),
    );
  }

  async #startBackgroundWork(): Promise<void> {
    await this.library.share.check();
    this.#events.notifyLibraryStatus({ libraryId: this.libraryId, online: this.isOnline });
    this.library.share.watch(this.library.signal).catch(() => null);
    watchFolder({
      report: (changes) => {
        this.#handleWatcherChanges(changes);
      },
      root: this.library.root,
      share: this.library.share,
      signal: this.library.signal,
    });
    this.mediaPass.start();
    this.#initialCheckDone = this.library
      .checkEveryFolder()
      .then(async () => {
        if (this.#closed) {
          return;
        }
        await this.library.catalog.committed();
        this.mediaPass.wake();
        this.scheduleCatalogChangeCheck(true);
        this.snapshots.rebuildIfChanged().catch((error: unknown) => {
          if (!this.#closed) {
            log('initial snapshot build failed: %s', errorMessage(error));
          }
        });
      })
      .catch((error: unknown) => {
        if (!this.#closed) {
          log('initial folder check failed: %s', errorMessage(error));
        }
      });
  }

  #handleWatcherChanges(changes: PathChanges): void {
    this.#watcherQueue
      .run(async () => {
        if (this.#closed) {
          return;
        }
        if (changes.everything) {
          this.library.forget();
          await this.library.checkEveryFolder();
        } else if (changes.changed.length > 0) {
          await describeAndRecordWatcherChanges({
            changed: changes.changed,
            library: this.library,
            lookupDb: this.#lookupDb,
            outsideChanges: this.primary?.outsideChanges ?? null,
          });
        }
        await this.library.catalog.committed();
        this.mediaPass.wake();
        this.scheduleCatalogChangeCheck(true);
      })
      .catch((error: unknown) => {
        if (!this.#closed) {
          log('watcher change handling failed: %s', errorMessage(error));
        }
      });
  }

  scheduleCatalogChangeCheck(structural: boolean): void {
    if (this.#closed) {
      return;
    }
    if (structural) {
      this.#pendingStructuralChange = true;
    }
    this.#changeCheckQueue
      .run(async () => {
        if (this.#closed) {
          return;
        }
        const previous = this.#catalogMeta;
        const current = await this.readCatalogMeta();
        if (
          !current ||
          (previous &&
            current.epoch === previous.epoch &&
            current.changeNumber <= previous.changeNumber)
        ) {
          return;
        }
        const detailsOnly = !this.#pendingStructuralChange;
        this.#pendingStructuralChange = false;
        this.#events.notifyCatalogChanged({
          catalogEpoch: current.epoch,
          detailsOnly,
          latestChangeNumber: current.changeNumber,
          libraryId: this.libraryId,
        });
      })
      .catch(() => null);
  }
}
