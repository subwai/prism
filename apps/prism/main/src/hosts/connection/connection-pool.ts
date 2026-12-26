import { CONNECT_TIMEOUT_MS, connectToHost } from '#hosts/connection/connect-to-host';
import type { HostStore } from '#hosts/store';
import { formatHostOrigin, hostOrigins, type LiveHostEndpoint } from '#photos/host-origins';
import { Http2SyncClient, SyncTransportError } from '@prism/sync';

// Mutual TLS (mTLS) means both this Mac and Prism Host prove who they are with certificates during
// the encrypted handshake, using saved public-key fingerprints instead of a certificate authority.
// HTTP/2 multiplexes many independent requests over one shared connection, so live viewer requests
// do not wait for a fresh TLS handshake each time.

/** Looks for a fresh LAN mDNS endpoint for `hostId` after its remembered addresses failed. */
export type DiscoverLiveAddress = (
  hostId: string,
  options: { excludeOrigins: ReadonlySet<string>; signal?: AbortSignal },
) => Promise<LiveHostEndpoint | null>;

/** Options for configuring `HostConnectionPool`. */
export interface HostConnectionPoolOptions {
  /** Custom HTTP/2 connector (for unit tests); defaults to `Http2SyncClient.connect`. */
  connectClient?: typeof Http2SyncClient.connect;
  connectTimeoutMs?: number;
  /** On-demand mDNS lookup run when a host's remembered addresses cannot be reached. */
  discoverLiveAddress?: DiscoverLiveAddress;
  /** Optional lookup for a host's live mDNS endpoint on the home LAN. */
  resolveLiveAddress?: (hostId: string) => LiveHostEndpoint | null;
}

/**
 * Maintains one reusable pinned-mTLS HTTP/2 connection per active host in the main process,
 * separate from `host-worker`'s connection so live viewer media and admin calls never queue
 * behind bulk catalog sync.
 */
export class HostConnectionPool {
  private readonly store: HostStore;
  private readonly connectClient: typeof Http2SyncClient.connect;
  private readonly connectTimeoutMs: number;
  private readonly discoverLiveAddress: DiscoverLiveAddress | undefined;
  private readonly resolveLiveAddress: ((hostId: string) => LiveHostEndpoint | null) | undefined;
  private readonly clients = new Map<string, Http2SyncClient>();
  private readonly pending = new Map<string, Promise<Http2SyncClient>>();
  private readonly generation = new Map<string, number>();

  constructor(store: HostStore, options: HostConnectionPoolOptions = {}) {
    this.store = store;
    this.connectClient = options.connectClient ?? Http2SyncClient.connect;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.discoverLiveAddress = options.discoverLiveAddress;
    this.resolveLiveAddress = options.resolveLiveAddress;
  }

  /** Returns whether `hostId` currently has an open pooled connection. */
  hasActiveConnection(hostId: string): boolean {
    return this.clients.has(hostId);
  }

  /** Returns a reusable pinned-mTLS HTTP/2 client for `hostId`, connecting on demand. */
  getClient(hostId: string, signal?: AbortSignal): Promise<Http2SyncClient> {
    const existing = this.clients.get(hostId);
    if (existing) {
      return Promise.resolve(existing);
    }
    const inFlight = this.pending.get(hostId);
    if (inFlight) {
      return inFlight;
    }
    const gen = this.generation.get(hostId) ?? 0;
    const connecting = this.connectHost(hostId, gen, signal).finally(() => {
      if (this.pending.get(hostId) === connecting) {
        this.pending.delete(hostId);
      }
    });
    this.pending.set(hostId, connecting);
    return connecting;
  }

  /**
   * Runs `operation` against `hostId`'s pooled client. If an already-pooled session dropped
   * before completing (for example after idle timeout or network sleep), reconnects once.
   */
  async withClient<Result>(
    hostId: string,
    operation: (client: Http2SyncClient) => Promise<Result>,
    signal?: AbortSignal,
  ): Promise<Result> {
    const wasPooled = this.clients.has(hostId);
    const client = await this.getClient(hostId, signal);
    try {
      return await this.runWithEviction(hostId, client, operation);
    } catch (error) {
      const canRetry =
        wasPooled &&
        !signal?.aborted &&
        error instanceof SyncTransportError &&
        error.code === 'connection-closed';
      if (!canRetry) {
        throw error;
      }
      const freshClient = await this.getClient(hostId, signal);
      return await this.runWithEviction(hostId, freshClient, operation);
    }
  }

  private async runWithEviction<Result>(
    hostId: string,
    client: Http2SyncClient,
    operation: (client: Http2SyncClient) => Promise<Result>,
  ): Promise<Result> {
    try {
      return await operation(client);
    } catch (error) {
      if (error instanceof SyncTransportError && error.code === 'connection-closed') {
        this.evictIfSame(hostId, client);
      }
      throw error;
    }
  }

  /** Closes and removes any pooled connection for `hostId`. */
  async closeHost(hostId: string): Promise<void> {
    this.generation.set(hostId, (this.generation.get(hostId) ?? 0) + 1);
    const client = this.clients.get(hostId);
    this.clients.delete(hostId);
    if (client) {
      await client.close();
    }
  }

  /** Closes every pooled HTTP/2 connection cleanly before quitting. */
  async closeAll(): Promise<void> {
    const hostIds = [...new Set([...this.clients.keys(), ...this.pending.keys()])];
    await Promise.allSettled(hostIds.map((hostId) => this.closeHost(hostId)));
  }

  private evictIfSame(hostId: string, client: Http2SyncClient): void {
    if (this.clients.get(hostId) === client) {
      this.clients.delete(hostId);
      client.close().catch(() => null);
    }
  }

  private async connectHost(
    hostId: string,
    expectedGeneration: number,
    signal?: AbortSignal,
  ): Promise<Http2SyncClient> {
    const host = await this.store.getSavedHost(hostId);
    if (!host) {
      throw new Error(`Unknown paired host: ${hostId}`);
    }
    const { certificatePem, privateKeyPem } = await this.store.getOrCreateIdentity();
    const connectOrigin = async (origin: string): Promise<Http2SyncClient> => {
      const client = await this.connectClient({
        clientIdentity: { certificatePem, privateKeyPem },
        connectTimeoutMs: this.connectTimeoutMs,
        mode: { expectedHostFingerprint: host.fingerprint, kind: 'pinned' },
        origin,
        signal,
      });
      // If `closeHost` ran while connecting, drop this client instead of keeping it.
      if ((this.generation.get(hostId) ?? 0) !== expectedGeneration) {
        await client.close();
        throw new SyncTransportError('connection-closed', 'Host connection was closed.');
      }
      this.clients.set(hostId, client);
      return client;
    };
    const liveEndpoint = this.resolveLiveAddress?.(hostId) ?? null;
    try {
      return await connectToHost({
        connect: connectOrigin,
        host,
        liveEndpoint,
        signal,
      });
    } catch (initialError) {
      if (
        !this.discoverLiveAddress ||
        signal?.aborted ||
        (initialError instanceof SyncTransportError && initialError.code === 'aborted')
      ) {
        throw initialError;
      }
      const excludeOrigins = new Set(
        hostOrigins(host, liveEndpoint).map((origin) => origin.toLowerCase()),
      );
      const discovered = await this.discoverLiveAddress(hostId, { excludeOrigins, signal });
      if (!discovered) {
        throw initialError;
      }
      const freshOrigin = formatHostOrigin(discovered.address, discovered.port);
      if (excludeOrigins.has(freshOrigin.toLowerCase())) {
        throw initialError;
      }
      try {
        return await connectOrigin(freshOrigin);
      } catch (freshError) {
        if (freshError instanceof SyncTransportError && freshError.code === 'aborted') {
          throw freshError;
        }
        if (initialError instanceof SyncTransportError && initialError.code === 'pin-mismatch') {
          throw initialError;
        }
        throw freshError;
      }
    }
  }
}
