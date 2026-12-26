import { discoverHostEndpoint } from '#hosts/discovery/discover-host-endpoint';
import type { LiveHostEndpoint } from '#photos/host-origins';
import type { DiscoveredHost } from '@prism/shared';
import type { MdnsHostBrowser } from '@prism/sync';

/** Options for `HostDiscovery`. */
export interface HostDiscoveryOptions {
  /** Shared mDNS browser for `_prism._tcp.local` announcements. */
  browser: MdnsHostBrowser;
  /** Maximum time an on-demand reconnect lookup waits before giving up. */
  discoverTimeoutMs?: number;
  /** Called whenever discovered hosts change on the LAN. */
  onChange: (discovered: readonly DiscoveredHost[]) => void;
  /** Persists updated local addresses for any paired host seen on mDNS. */
  persistAddresses: (discovered: readonly DiscoveredHost[]) => Promise<void>;
}

/**
 * Coordinates shared mDNS discovery across renderer windows, offline host libraries, and on-demand
 * connection-pool lookups so starting or stopping one consumer never disrupts another.
 */
export class HostDiscovery {
  private readonly browser: MdnsHostBrowser;
  private readonly discoverTimeoutMs: number | undefined;
  private readonly persistAddresses: (discovered: readonly DiscoveredHost[]) => Promise<void>;
  private readonly holders = new Set<symbol>();
  private readonly closeController = new AbortController();
  private readonly unsubscribeBrowser: () => void;
  private uiRelease: (() => void) | null = null;
  private pendingSaves: Promise<unknown> = Promise.resolve();

  constructor(options: HostDiscoveryOptions) {
    this.browser = options.browser;
    this.discoverTimeoutMs = options.discoverTimeoutMs;
    this.persistAddresses = options.persistAddresses;
    this.unsubscribeBrowser = this.browser.onChange((discovered) => {
      this.queuePersist(discovered);
      options.onChange(discovered);
    });
  }

  /** Keeps mDNS discovery running until the returned release callback is called. */
  retain(): () => void {
    if (this.closeController.signal.aborted) {
      return () => {
        // Discovery already closed.
      };
    }
    const token = Symbol('discovery');
    this.holders.add(token);
    if (this.holders.size === 1) {
      this.browser.start();
    }
    return () => {
      if (this.holders.delete(token) && this.holders.size === 0) {
        this.browser.stop();
      }
    };
  }

  /**
   * Keeps mDNS discovery running while a host library is offline, sends an immediate query if the
   * browser is already listening, and persists any already-heard addresses.
   */
  retainForOfflineHost(): () => void {
    const release = this.retain();
    this.browser.query();
    const discovered = this.browser.list();
    if (discovered.length > 0) {
      this.queuePersist(discovered);
    }
    return release;
  }

  startUi(): void {
    this.uiRelease ??= this.retain();
  }

  stopUi(): void {
    this.uiRelease?.();
    this.uiRelease = null;
  }

  /** Returns the current mDNS endpoint for `hostId`, if heard recently. */
  resolveLiveAddress(hostId: string): LiveHostEndpoint | null {
    const live = this.browser.list().find((host) => host.hostId === hostId);
    return live ? { address: live.address, port: live.port } : null;
  }

  /** Looks briefly on mDNS for an untried LAN endpoint for `hostId` after a connect failure. */
  discoverEndpoint(
    hostId: string,
    options: { excludeOrigins: ReadonlySet<string>; signal?: AbortSignal },
  ): Promise<LiveHostEndpoint | null> {
    const signal = options.signal
      ? AbortSignal.any([this.closeController.signal, options.signal])
      : this.closeController.signal;
    return discoverHostEndpoint({
      browser: this.browser,
      excludeOrigins: options.excludeOrigins,
      hostId,
      retainDiscovery: () => this.retain(),
      signal,
      timeoutMs: this.discoverTimeoutMs,
    });
  }

  /** Waits until all queued mDNS address saves have finished writing to disk. */
  flushSaves(): Promise<unknown> {
    return this.pendingSaves;
  }

  /** Aborts in-flight lookups, releases all leases, and stops the mDNS browser. */
  close(): void {
    this.closeController.abort();
    this.uiRelease = null;
    this.holders.clear();
    this.unsubscribeBrowser();
    this.browser.stop();
  }

  private queuePersist(discovered: readonly DiscoveredHost[]): void {
    this.pendingSaves = this.pendingSaves
      .then(() => this.persistAddresses(discovered))
      .catch(() => null);
  }
}
