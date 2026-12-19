import { runCatalogSyncPass } from '#photos/host-worker/catalog-sync';
import {
  type ClientTlsIdentity,
  connectToHostOrigins,
  defaultHostConnector,
  type HostClientConnector,
  type HostSyncClientOptions,
  type HostSyncStatus,
  IncompatibleHostError,
  mapHostActivity,
  openHostEventStream,
  readClientIdentityFile,
  verifyHostCapabilities,
  waitWithBackoff,
} from '#photos/host-worker/sync-connection';
import { type Activity, debug, errorMessage, JoinableRun, Listeners } from '@prism/shared';
import type { HostActivity, HostCapabilities, HostEvent, SyncTransportClient } from '@prism/sync';

export type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
export type { HostSyncClientOptions, HostSyncStatus } from '#photos/host-worker/sync-connection';

const log = debug('host-worker:sync');
// A look taking over 5 s counts as offline so browsing never waits on a stalled host.
const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

/**
 * Owns `host-worker`'s dedicated HTTP/2 connection to Prism Host: capability/version negotiation,
 * catalog sync scheduling, live NDJSON push events, and gentle offline backoff with zero retry
 * storms.
 */
export class HostSyncClient {
  readonly #options: HostSyncClientOptions;
  readonly #connect: HostClientConnector;
  readonly #controller = new AbortController();
  readonly #activityListeners = new Listeners();
  readonly #statusListeners = new Listeners<HostSyncStatus>();
  readonly #onlineListeners = new Listeners<HostCapabilities>();
  readonly #syncRun: JoinableRun<void>;

  #identityPromise: Promise<ClientTlsIdentity> | null = null;
  #client: SyncTransportClient | null = null;
  #hostActivity: HostActivity | null = null;
  #hostLibraryOffline = false;
  #status: HostSyncStatus = { kind: 'connecting' };
  #paused = false;
  #started = false;
  #pendingSync = false;
  #hintEpoch: string | null = null;
  #wakeResolve: (() => void) | null = null;
  #loopPromise: Promise<void> | null = null;

  constructor(options: HostSyncClientOptions) {
    this.#options = options;
    this.#connect = options.connect ?? defaultHostConnector;
    this.#syncRun = new JoinableRun(() => this.#drainSync());
    if (options.catalogStore.updateRequiredMessage) {
      this.#status = { kind: 'readOnlyNewer', reason: options.catalogStore.updateRequiredMessage };
    }
  }

  /** Active HTTP/2 connection shared with `HostThumbnailStreamer`, or `null` while offline. */
  getClient = (): SyncTransportClient | null => this.#client;

  /** Current connection / compatibility status of this host worker. */
  status = (): HostSyncStatus => this.#status;

  /** Combined activity snapshot shown in the desktop app's activity panel. */
  activity(): Activity {
    const local = this.#options.catalogStore.activity();
    const isOffline = this.#client === null || this.#hostLibraryOffline;
    return mapHostActivity(this.#hostActivity, local, isOffline);
  }

  onActivityChange = (listener: () => void): (() => void) => this.#activityListeners.add(listener);
  onStatusChange = (listener: (status: HostSyncStatus) => void): (() => void) =>
    this.#statusListeners.add(listener);
  onOnline = (listener: (capabilities: HostCapabilities) => void): (() => void) =>
    this.#onlineListeners.add(listener);

  /** Starts the background connection, sync, and live-event loop. Safe to call once. */
  start(): void {
    if (this.#started || this.#controller.signal.aborted) {
      return;
    }
    this.#started = true;
    this.#loopPromise = this.#runLoop();
  }

  /** Pauses or resumes background change syncs triggered by live pushes. */
  setPaused(paused: boolean): void {
    const changed = this.#paused !== paused;
    this.#paused = paused;
    if (changed && !paused) {
      this.refresh();
    }
  }

  /** Requests an immediate sync (or wakes the reconnect timer when offline). */
  refresh(): void {
    if (this.#controller.signal.aborted || this.#status.kind === 'incompatible') {
      return;
    }
    if (this.#client) {
      this.#requestSync();
    } else {
      this.#wakeResolve?.();
    }
  }

  /** Waits until any currently queued or running sync pass completes (useful for tests). */
  whenSyncIdle = async (): Promise<void> => {
    await this.#syncRun.underWay;
  };

  /** Stops the sync loop and closes the dedicated HTTP/2 connection cleanly. */
  async close(): Promise<void> {
    this.#controller.abort();
    this.#wakeResolve?.();
    const active = this.#client;
    this.#client = null;
    await active?.close().catch(() => null);
    await this.#loopPromise?.catch(() => null);
  }

  #setStatus(next: HostSyncStatus): void {
    const previous = this.#status;
    const prevReason = 'reason' in previous ? previous.reason : undefined;
    const nextReason = 'reason' in next ? next.reason : undefined;
    if (previous.kind === next.kind && prevReason === nextReason) {
      return;
    }
    this.#status = next;
    this.#statusListeners.tell(next);
    this.#activityListeners.tell();
  }

  #markConnectedStatus(): void {
    const { updateRequiredMessage } = this.#options.catalogStore;
    this.#setStatus(
      updateRequiredMessage
        ? { kind: 'readOnlyNewer', reason: updateRequiredMessage }
        : { kind: 'online' },
    );
  }

  #loadIdentity(): Promise<ClientTlsIdentity> {
    if (this.#options.clientIdentity) {
      return Promise.resolve(this.#options.clientIdentity);
    }
    this.#identityPromise ??= readClientIdentityFile(this.#options.config.identityFile);
    return this.#identityPromise;
  }

  async #runLoop(): Promise<void> {
    const initialBackoffMs = this.#options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    const maxBackoffMs = this.#options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    const connectTimeoutMs = this.#options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const requestTimeoutMs = this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    let backoffMs = initialBackoffMs;
    while (!this.#controller.signal.aborted) {
      let client: SyncTransportClient | null = null;
      try {
        client = await connectToHostOrigins({
          clientIdentity: await this.#loadIdentity(),
          config: this.#options.config,
          connect: this.#connect,
          connectTimeoutMs,
          signal: this.#controller.signal,
        });
        const capabilities = await verifyHostCapabilities({
          client,
          config: this.#options.config,
          requestTimeoutMs,
          signal: this.#controller.signal,
        });
        this.#client = client;
        backoffMs = initialBackoffMs;
        this.#markConnectedStatus();
        this.#onlineListeners.tell(capabilities);
        // Open the live event stream before the initial sync so pushes arriving during a snapshot
        // download are never missed and host activity streams immediately.
        const eventStream = await openHostEventStream({
          client,
          requestTimeoutMs,
          signal: this.#controller.signal,
        });
        if (!this.#options.catalogStore.isReadOnlyNewer && capabilities.libraryId !== null) {
          this.#requestSync(capabilities.catalogEpoch);
        }
        for await (const event of eventStream) {
          if (this.#controller.signal.aborted) {
            break;
          }
          this.#handleEvent(event);
        }
      } catch (error) {
        if (this.#controller.signal.aborted) {
          break;
        }
        if (error instanceof IncompatibleHostError) {
          log('host version/library incompatible: %s', error.message);
          this.#setStatus({ kind: 'incompatible', reason: error.message });
          await client?.close().catch(() => null);
          return;
        }
        const reason = errorMessage(error);
        log('host offline (%s); retrying in %d ms', reason, backoffMs);
        this.#setStatus({ kind: 'offline', reason });
      } finally {
        if (this.#client === client) {
          this.#client = null;
        }
        await client?.close().catch(() => null);
        this.#activityListeners.tell();
      }
      if (this.#controller.signal.aborted) {
        break;
      }
      await waitWithBackoff({
        delayMs: backoffMs,
        registerWake: (wake) => {
          this.#wakeResolve = wake;
        },
        signal: this.#controller.signal,
      });
      backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
    }
  }

  #handleEvent(event: HostEvent): void {
    switch (event.kind) {
      case 'catalog-changed': {
        if (event.libraryId === this.#options.config.libraryId && !this.#paused) {
          this.#requestSync(event.catalogEpoch);
        }
        break;
      }
      case 'activity': {
        this.#hostActivity = event.activity;
        this.#activityListeners.tell();
        break;
      }
      case 'library-status': {
        if (event.libraryId === this.#options.config.libraryId) {
          this.#hostLibraryOffline = !event.online;
          this.#activityListeners.tell();
        }
        break;
      }
      case 'heartbeat': {
        break;
      }
      default: {
        event satisfies never;
      }
    }
  }

  #requestSync(hintEpoch?: string | null): void {
    if (!this.#client || this.#options.catalogStore.isReadOnlyNewer) {
      return;
    }
    this.#pendingSync = true;
    this.#hintEpoch = hintEpoch ?? this.#hintEpoch;
    this.#syncRun.run().catch((error: unknown) => {
      if (!this.#controller.signal.aborted) {
        log('background sync failed: %s', errorMessage(error));
      }
    });
  }

  async #drainSync(): Promise<void> {
    while (this.#pendingSync && !this.#controller.signal.aborted && this.#client) {
      this.#pendingSync = false;
      const hintEpoch = this.#hintEpoch;
      this.#hintEpoch = null;
      await this.#executeSyncPass(this.#client, hintEpoch);
    }
  }

  async #executeSyncPass(client: SyncTransportClient, hostEpoch: string | null): Promise<void> {
    const result = await runCatalogSyncPass({
      catalogStore: this.#options.catalogStore,
      client,
      hostEpoch,
      onUpgrading: this.#options.onUpgrading,
      requestTimeoutMs: this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      signal: this.#controller.signal,
    });
    if (result.kind === 'updated') {
      if (result.readOnlyNewer) {
        this.#markConnectedStatus();
      }
      await this.#options.onCatalogUpdated(result.update);
    }
  }
}
