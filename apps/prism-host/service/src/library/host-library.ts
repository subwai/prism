import { type CatalogLookupConnection, closeCatalogLookup } from '#database/open';
import { CatalogChangeNotifier } from '#library/catalog-change-notifier';
import type { HostDetailsPass } from '#library/details-pass';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import {
  type HostLibraryRuntimeOptions,
  type OpenedHostLibraryResources,
  openHostLibraryResources,
} from '#library/host-library-setup';
import { closeHostPrimary, type HostPrimary } from '#library/host-primary';
import type { HostPreviewCache } from '#library/preview-cache';
import type { HostThumbnails } from '#library/thumbnails/host-thumbnails';
import type { MirrorPuller } from '#mirror/mirror-puller';
import { ByteRateLimiter } from '#operations/for-mirrors/byte-rate-limiter';
import { describeAndRecordWatcherChanges } from '#operations/outside-changes/outside-watcher';
import {
  findCatalogEntriesByNumbers,
  findCatalogEntryByNumber,
  findCatalogEntryInFolder,
  type HostCatalogEntryRecord,
  listCatalogEntriesAfter,
  listCatalogEntriesInFolder,
} from '#repositories/catalog-entries';
import type { SnapshotManager } from '#snapshots/snapshot-manager';
import type { CatalogMeta } from '@prism/catalog';
import { type PathChanges, type PhotoLibrary, watchFolder } from '@prism/library';
import { debug, errorMessage, OneAfterAnother, placeOf } from '@prism/shared';
import type { HostActivity } from '@prism/sync';

const log = debug('host:library');

/**
 * Owns the live library runtime inside Prism Host: standalone catalog (`views: false`),
 * native-walk `PhotoLibrary` with volume-identity guard, details and packed thumbnails, scheduled
 * zstd snapshots, bounded previews, live NDJSON change/activity notifications, and on a primary
 * host the uploads waiting to be filed and the notes it applies, or on a mirror its primary's
 * changes.
 */
export class HostLibraryRuntime {
  readonly catalogFile: string;
  readonly library: PhotoLibrary;
  readonly libraryId: string;
  readonly libraryRootPath: string;
  /** The disk and folder it expects at `libraryRootPath`; anything else there counts as offline. */
  readonly identityCheck: HostLibraryRuntimeOptions['identityCheck'];
  readonly detailsPass: HostDetailsPass;
  readonly migrations: readonly string[];
  readonly previewCache: HostPreviewCache;
  readonly snapshots: SnapshotManager;
  readonly thumbnails: HostThumbnails;
  /** What only a primary has: its uploads, notes and operation log; `null` on any other host. */
  readonly primary: HostPrimary | null;
  /** Tells clients when the catalog changes. */
  readonly changeNotifier: CatalogChangeNotifier;
  /** Follows the library's primary, on a mirror; `null` on any other host. */
  readonly mirror: MirrorPuller | null;
  /** Throttles the file bytes mirrors read while live clients read the disks. */
  readonly mirrorRateLimiter: ByteRateLimiter;

  readonly #events: HostEventBroadcaster;
  readonly #lookupDb: CatalogLookupConnection;
  readonly #nowMs: () => number;
  readonly #unsubscribe: (() => void)[] = [];
  readonly #watcherQueue = new OneAfterAnother();

  #initialCheckDone: Promise<void> = Promise.resolve();
  #hasCheckedFolders = false;
  #closed = false;

  private constructor(resources: OpenedHostLibraryResources) {
    this.catalogFile = resources.catalogFile;
    this.library = resources.library;
    this.libraryId = resources.libraryId;
    this.libraryRootPath = resources.libraryRootPath;
    this.identityCheck = resources.identityCheck;
    this.detailsPass = resources.detailsPass;
    this.migrations = resources.migrations;
    this.previewCache = resources.previewCache;
    this.snapshots = resources.snapshots;
    this.thumbnails = resources.thumbnails;
    this.primary = resources.primary;
    this.mirror = resources.mirror;
    this.mirrorRateLimiter = new ByteRateLimiter({ nowMs: resources.nowMs });
    this.#events = resources.events;
    this.#lookupDb = resources.lookupDb;
    this.#nowMs = resources.nowMs;
    this.changeNotifier = new CatalogChangeNotifier(resources);

    this.#wireEvents();
  }

  /** Opens and starts the full read-only library runtime for `options.libraryRootPath`. */
  static async open(options: HostLibraryRuntimeOptions): Promise<HostLibraryRuntime> {
    let runtimeRef: HostLibraryRuntime | null = null;
    const resources = await openHostLibraryResources(options, {
      onActivityChanged: () => runtimeRef?.emitActivity(),
      onDetailsWritten: () => runtimeRef?.changeNotifier.scheduleCheck(false),
      onLibraryWritten: () => runtimeRef?.changeNotifier.scheduleCheck(true),
    });
    const runtime = new HostLibraryRuntime(resources);
    runtimeRef = runtime;
    await runtime.#startBackgroundWork();
    return runtime;
  }

  get catalogEpoch(): string | null {
    return this.changeNotifier.meta?.epoch ?? null;
  }

  get latestChangeNumber(): number {
    return this.changeNotifier.meta?.changeNumber ?? 0;
  }

  get isOnline(): boolean {
    return this.library.share.state === 'online';
  }

  /** Whether the catalog lists the whole library, as a check since the start found it. */
  get hasCheckedFolders(): boolean {
    return this.#hasCheckedFolders;
  }

  async checkOnline(): Promise<boolean> {
    return (await this.library.share.check()) === 'online';
  }

  readCatalogMeta(): Promise<CatalogMeta | null> {
    return this.changeNotifier.readMeta();
  }

  findEntryByNumber(entryNumber: number): HostCatalogEntryRecord | null {
    return this.#closed ? null : findCatalogEntryByNumber(this.#lookupDb, entryNumber);
  }

  findEntriesByNumbers(entryNumbers: readonly number[]): Map<number, HostCatalogEntryRecord> {
    return this.#closed ? new Map() : findCatalogEntriesByNumbers(this.#lookupDb, entryNumbers);
  }

  /** The file or folder at the library-relative path `id`, or `null` if the catalog holds none. */
  findEntryByPath(id: string): HostCatalogEntryRecord | null {
    const { name, parentId } = placeOf(id);
    const place = { folderId: parentId, name };
    return this.#closed ? null : findCatalogEntryInFolder(this.#lookupDb, place);
  }

  isInCatalog(id: string): boolean {
    return this.findEntryByPath(id) !== null;
  }

  /** Up to `limit` of the catalog's files and folders numbered after `after`, in that order. */
  listEntriesAfter(after: number, limit: number): HostCatalogEntryRecord[] {
    return this.#closed ? [] : listCatalogEntriesAfter(this.#lookupDb, { after, limit });
  }

  /** What is directly in the folder `folderId`. Throws once closed: empty would mislead a check. */
  listEntriesInFolder(folderId: string): HostCatalogEntryRecord[] {
    return listCatalogEntriesInFolder(this.#lookupDb, folderId);
  }

  /** Builds the current `HostActivity` snapshot for `/api/v1/activity` and `/api/v1/events`. */
  currentActivity(): HostActivity {
    const activity = this.library.activity.current();
    return {
      connectedClients: this.#events.connectedClients,
      details: activity.details,
      jobs: activity.jobs,
      lastCheck: activity.lastCheck,
      offline: activity.offline,
      packedThumbnails: this.#closed ? null : this.thumbnails.progress(activity.details),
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

  /** Has every connected device ask for its role again, after an owner changed one. */
  askDevicesToCheckRoles(): void {
    this.#events.repeatLibraryStatus({ libraryId: this.libraryId, online: this.isOnline });
  }

  /** Waits for the initial folder check, queued catalog writes, and background details pass. */
  async waitUntilReady(): Promise<void> {
    await this.#initialCheckDone;
    await this.library.catalog.committed();
    await this.detailsPass.whenIdle();
    await this.library.catalog.committed();
    await this.readCatalogMeta();
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.changeNotifier.close();
    await this.mirror?.close();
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
    await this.thumbnails.store.close().catch(() => null);
  }

  #wireEvents(): void {
    this.#unsubscribe.push(
      this.library.onFoldersChanged(() => {
        this.detailsPass.wake();
        this.changeNotifier.scheduleCheck(true);
      }),
      this.library.activity.onChange(() => {
        this.emitActivity();
        this.changeNotifier.scheduleCheck(false);
      }),
      this.library.share.onChange((state) => {
        const online = state === 'online';
        this.#events.notifyLibraryStatus({ libraryId: this.libraryId, online });
        this.emitActivity();
        if (online) {
          this.detailsPass.wake();
        }
      }),
      this.library.onDetailsForgotten(() => {
        this.detailsPass.wake();
      }),
    );
  }

  async #startBackgroundWork(): Promise<void> {
    await this.library.share.check();
    // Also how connected Macs hear that the library opened again for another role of the host's.
    this.#events.notifyLibraryStatus({ libraryId: this.libraryId, online: this.isOnline });
    this.library.share.watch(this.library.signal).catch(() => null);
    watchFolder({
      report: (changes) => this.#handleWatcherChanges(changes),
      root: this.library.root,
      share: this.library.share,
      signal: this.library.signal,
    });
    this.detailsPass.start();
    this.#initialCheckDone = this.library
      .checkEveryFolder()
      .then(async () => {
        if (this.#closed) {
          return;
        }
        await this.library.catalog.committed();
        this.#hasCheckedFolders = this.isOnline;
        this.detailsPass.wake();
        this.changeNotifier.scheduleCheck(true);
        this.snapshots
          .rebuildIfChanged()
          .catch((error: unknown) => this.#logFailure('initial snapshot build', error));
      })
      .catch((error: unknown) => this.#logFailure('initial folder check', error));
  }

  /** Logs that `work` failed, unless closing the library is what cut it off. */
  #logFailure(work: string, error: unknown): void {
    if (!this.#closed) {
      log('%s failed: %s', work, errorMessage(error));
    }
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
        this.detailsPass.wake();
        this.changeNotifier.scheduleCheck(true);
      })
      .catch((error: unknown) => this.#logFailure('watcher change handling', error));
  }
}
