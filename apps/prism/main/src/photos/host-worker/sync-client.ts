import { CONNECT_TIMEOUT_MS } from '#hosts/connection/connect-to-host';
import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
import { CatalogSyncRunner } from '#photos/host-worker/catalog-sync-runner';
import {
  type ClientTlsIdentity,
  connectToHostOrigins,
  defaultHostConnector,
  hasSameRoles,
  type HostClientConnector,
  type HostSyncClientOptions,
  type HostSyncStatus,
  IncompatibleHostError,
  isSameStatus,
  mapHostActivity,
  openHostEventStream,
  readClientIdentityFile,
  verifyHostCapabilities,
  waitWithBackoff,
} from '#photos/host-worker/sync-connection';
import { type Activity, debug, errorMessage, Listeners } from '@prism/shared';
import type {
  EditingRoles,
  HostActivity,
  HostCapabilities,
  HostEvent,
  SyncTransportClient,
} from '@prism/sync';

export type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
export type { HostSyncClientOptions, HostSyncStatus } from '#photos/host-worker/sync-connection';

const log = debug('host-worker:sync');
// A look taking over 5 s counts as offline so browsing never waits on a stalled host.
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

/**
 * Owns `host-worker`'s dedicated HTTP/2 connection to Prism Host: version negotiation, asking for
 * a catalog sync when there is something new, live NDJSON push events, this Mac's role and the
 * host's, and gentle offline backoff with zero retry storms.
 */
export class HostSyncClient {
  readonly #options: HostSyncClientOptions;
  readonly #connect: HostClientConnector;
  readonly #controller = new AbortController();
  readonly #activityListeners = new Listeners();
  readonly #statusListeners = new Listeners<HostSyncStatus>();
  readonly #onlineListeners = new Listeners<HostCapabilities>();
  readonly #requestTimeoutMs: number;
  readonly #catalogSync: CatalogSyncRunner;

  #identityPromise: Promise<ClientTlsIdentity> | null = null;
  #client: SyncTransportClient | null = null;
  #roles: EditingRoles | null = null;
  #hostActivity: HostActivity | null = null;
  #hostLibraryOffline = false;
  #status: HostSyncStatus = { kind: 'connecting' };
  #paused = false;
  #started = false;
  #wakeResolve: (() => void) | null = null;
  #loopPromise: Promise<void> | null = null;

  constructor(options: HostSyncClientOptions) {
    this.#options = options;
    this.#connect = options.connect ?? defaultHostConnector;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.#catalogSync = new CatalogSyncRunner({
      catalogStore: options.catalogStore,
      getClient: this.getClient,
      onCatalogUpdated: (update) => this.#catalogUpdated(update),
      onUpgrading: options.onUpgrading,
      requestTimeoutMs: this.#requestTimeoutMs,
      signal: this.#controller.signal,
    });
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
  /** Calls `listener` on each connection, and when the host or this Mac gets another role. */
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
      this.#catalogSync.request();
    } else {
      this.#wakeResolve?.();
    }
  }

  /** Waits until any currently queued or running sync pass completes (useful for tests). */
  whenSyncIdle = (): Promise<void> => this.#catalogSync.whenIdle();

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
    if (isSameStatus(this.#status, next)) {
      return;
    }
    this.#status = next;
    this.#statusListeners.tell(next);
    this.#activityListeners.tell();
  }

  #markConnectedStatus(): void {
    const reason = this.#options.catalogStore.updateRequiredMessage;
    this.#setStatus(reason ? { kind: 'readOnlyNewer', reason } : { kind: 'online' });
  }

  async #catalogUpdated(update: CatalogSyncUpdate): Promise<void> {
    if (this.#options.catalogStore.isReadOnlyNewer) {
      this.#markConnectedStatus();
    }
    await this.#options.onCatalogUpdated(update);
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
    const connectTimeoutMs = this.#options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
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
        const capabilities = await this.#readCapabilities(client);
        this.#client = client;
        backoffMs = initialBackoffMs;
        this.#markConnectedStatus();
        this.#tellOnline(capabilities);
        // Open the live event stream before the initial sync so pushes arriving during a snapshot
        // download are never missed and host activity streams immediately.
        const eventStream = await openHostEventStream({
          client,
          requestTimeoutMs: this.#requestTimeoutMs,
          signal: this.#controller.signal,
        });
        if (capabilities.libraryId !== null) {
          this.#catalogSync.request(capabilities.catalogEpoch);
        }
        for await (const event of eventStream) {
          this.#handleEvent(event);
        }
        throw new Error('The host closed the connection.');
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
      // Returns at once if closed meanwhile, which ends the loop.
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
          this.#catalogSync.request(event.catalogEpoch);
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
          this.#checkRoles();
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

  #readCapabilities(client: SyncTransportClient): Promise<HostCapabilities> {
    return verifyHostCapabilities({
      client,
      config: this.#options.config,
      requestTimeoutMs: this.#requestTimeoutMs,
      signal: this.#controller.signal,
    });
  }

  #tellOnline(capabilities: HostCapabilities): void {
    this.#roles = capabilities;
    this.#onlineListeners.tell(capabilities);
  }

  /**
   * Asks for the host's role and this Mac's again. After either may have changed, the host sends the
   * library's status, while this connection stays open.
   */
  #checkRoles(): void {
    const client = this.#client;
    if (!client) {
      return;
    }
    this.#readCapabilities(client)
      .then((capabilities) => {
        if (client === this.#client && !hasSameRoles(this.#roles, capabilities)) {
          this.#tellOnline(capabilities);
        }
      })
      .catch((error: unknown) => log('reading the roles failed: %s', errorMessage(error)));
  }
}
