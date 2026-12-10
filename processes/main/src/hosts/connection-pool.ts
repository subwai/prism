import type { HostStore } from '#hosts/store';
import type { SavedHost } from '@prism/shared';
import { Http2SyncClient, SyncTransportError } from '@prism/sync';
import { isIPv6 } from 'node:net';

// Mutual TLS (mTLS) means both this Mac and Prism Host prove who they are with certificates during
// the encrypted handshake, using saved public-key fingerprints instead of a certificate authority.
// HTTP/2 multiplexes many independent requests over one shared connection, so live viewer requests
// do not wait for a fresh TLS handshake each time.

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;

/** Live local-network endpoint currently announced by a Prism Host over mDNS. */
export interface LiveHostEndpoint {
  address: string;
  port: number;
}

function parseValidPort(rawPort: string): number | null {
  if (!/^[1-9]\d{0,4}$/u.test(rawPort)) {
    return null;
  }
  const parsed = Number(rawPort);
  return parsed >= 1 && parsed <= 65_535 ? parsed : null;
}

/**
 * Formats an IPv4 address, IPv6 literal (bare or bracketed), or hostname (with optional explicit
 * `:port`) into an `https://` origin, falling back to `defaultPort` when no port is embedded.
 */
export function formatHostOrigin(address: string, defaultPort: number): string {
  const trimmed = address.trim();

  if (trimmed.startsWith('[')) {
    const closeIndex = trimmed.indexOf(']');
    if (closeIndex !== -1) {
      const ipv6Host = trimmed.slice(0, closeIndex + 1);
      const remainder = trimmed.slice(closeIndex + 1);
      if (remainder.startsWith(':')) {
        const explicitPort = parseValidPort(remainder.slice(1));
        if (explicitPort !== null) {
          return `https://${ipv6Host}:${explicitPort}`;
        }
      }
      return `https://${ipv6Host}:${defaultPort}`;
    }
  }

  if (isIPv6(trimmed)) {
    return `https://[${trimmed}]:${defaultPort}`;
  }

  const colonIndex = trimmed.indexOf(':');
  if (colonIndex !== -1 && !trimmed.includes(':', colonIndex + 1)) {
    const explicitPort = parseValidPort(trimmed.slice(colonIndex + 1));
    if (explicitPort !== null) {
      return `https://${trimmed.slice(0, colonIndex)}:${explicitPort}`;
    }
  }

  const host = trimmed.includes(':') ? `[${trimmed}]` : trimmed;
  return `https://${host}:${defaultPort}`;
}

/**
 * Returns deduplicated candidate `https://` origins for a saved host in priority order:
 * 1. Live mDNS local address (when discovered on the home LAN)
 * 2. Saved local address
 * 3. Custom hostname (such as a router DDNS name)
 * 4. Learned public IP address (IPv4 or IPv6)
 */
export function candidateOriginsOf(
  host: SavedHost,
  liveEndpoint: LiveHostEndpoint | null = null,
): string[] {
  const candidates: { address: string | null; port: number }[] = [
    ...(liveEndpoint ? [{ address: liveEndpoint.address, port: liveEndpoint.port }] : []),
    { address: host.addresses.local, port: host.port },
    { address: host.addresses.custom, port: host.port },
    { address: host.addresses.public, port: host.port },
  ];
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const candidate of candidates) {
    const normalized = candidate.address?.trim() ?? '';
    if (normalized.length === 0) {
      continue;
    }
    const origin = formatHostOrigin(normalized, candidate.port);
    const dedupeKey = origin.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    origins.push(origin);
  }
  return origins;
}

/** Options for configuring `HostConnectionPool`. */
export interface HostConnectionPoolOptions {
  connectTimeoutMs?: number;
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
  private readonly connectTimeoutMs: number;
  private readonly resolveLiveAddress: ((hostId: string) => LiveHostEndpoint | null) | undefined;
  private readonly clients = new Map<string, Http2SyncClient>();
  private readonly pending = new Map<string, Promise<Http2SyncClient>>();
  private readonly generation = new Map<string, number>();

  constructor(store: HostStore, options: HostConnectionPoolOptions = {}) {
    this.store = store;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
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
    const origins = candidateOriginsOf(host, this.resolveLiveAddress?.(hostId) ?? null);
    if (origins.length === 0) {
      throw new Error(`No network address saved for host "${host.displayName}".`);
    }

    const identity = await this.store.getOrCreateIdentity();
    let pinError: SyncTransportError | null = null;
    let lastError: unknown = null;

    for (const origin of origins) {
      if (signal?.aborted) {
        throw new SyncTransportError('aborted', 'Connection aborted.');
      }
      try {
        const client = await Http2SyncClient.connect({
          clientIdentity: {
            certificatePem: identity.certificatePem,
            privateKeyPem: identity.privateKeyPem,
          },
          connectTimeoutMs: this.connectTimeoutMs,
          mode: { expectedHostFingerprint: host.fingerprint, kind: 'pinned' },
          origin,
          signal,
        });

        // If `closeHost` ran while connecting, drop this client instead of caching it.
        if ((this.generation.get(hostId) ?? 0) !== expectedGeneration) {
          await client.close();
          throw new SyncTransportError('connection-closed', 'Host connection was closed.');
        }

        this.clients.set(hostId, client);
        return client;
      } catch (error) {
        if (error instanceof SyncTransportError && error.code === 'aborted') {
          throw error;
        }
        if (error instanceof SyncTransportError && error.code === 'pin-mismatch') {
          pinError = error;
        }
        lastError = error;
      }
    }

    throw pinError ?? lastError ?? new Error(`Could not connect to host "${host.displayName}".`);
  }
}
