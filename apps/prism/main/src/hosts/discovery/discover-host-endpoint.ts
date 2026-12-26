import { formatHostOrigin, type LiveHostEndpoint } from '#photos/host-origins';
import type { DiscoveredHost } from '@prism/shared';
import type { MdnsHostBrowser } from '@prism/sync';

/** How long a one-off mDNS lookup waits for a host to announce a fresh LAN address. */
const REDISCOVERY_TIMEOUT_MS = 1500;

/** Options for `discoverHostEndpoint`. */
export interface DiscoverHostEndpointOptions {
  /** The mDNS browser used to listen for LAN host announcements. */
  browser: Pick<MdnsHostBrowser, 'list' | 'onChange' | 'query'>;
  /** Lowercase `https://` origins already tried and failed, to skip stale cached entries. */
  excludeOrigins: ReadonlySet<string>;
  /** Stable identifier of the paired host to look for. */
  hostId: string;
  /** Keeps mDNS discovery running while the lookup is active; returns its release callback. */
  retainDiscovery: () => () => void;
  /** Cancels the lookup early if the caller aborts. */
  signal?: AbortSignal;
  /** Maximum time to wait for a new announcement before giving up. */
  timeoutMs?: number;
}

function findFreshEndpoint(
  hosts: readonly DiscoveredHost[],
  hostId: string,
  excludeOrigins: ReadonlySet<string>,
): LiveHostEndpoint | null {
  const match = hosts.find((host) => host.hostId === hostId);
  if (!match) {
    return null;
  }
  const origin = formatHostOrigin(match.address, match.port).toLowerCase();
  return excludeOrigins.has(origin) ? null : { address: match.address, port: match.port };
}

/**
 * Looks for a fresh LAN address for `hostId` over mDNS after its remembered addresses failed.
 * Returns immediately if the browser already knows an address that wasn't tried; otherwise keeps
 * discovery running briefly until a fresh announcement arrives, `signal` aborts, or `timeoutMs`
 * elapses.
 */
export function discoverHostEndpoint(
  options: DiscoverHostEndpointOptions,
): Promise<LiveHostEndpoint | null> {
  const {
    browser,
    excludeOrigins,
    hostId,
    retainDiscovery,
    signal,
    timeoutMs = REDISCOVERY_TIMEOUT_MS,
  } = options;
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  const alreadyKnown = findFreshEndpoint(browser.list(), hostId, excludeOrigins);
  if (alreadyKnown) {
    return Promise.resolve(alreadyKnown);
  }
  return new Promise<LiveHostEndpoint | null>((resolve) => {
    let settled = false;
    let releaseDiscovery: (() => void) | null = null;
    const onAbort = (): void => {
      finish(null);
    };
    const stopListening = browser.onChange((hosts) => {
      const fresh = findFreshEndpoint(hosts, hostId, excludeOrigins);
      if (fresh) {
        finish(fresh);
      }
    });
    const timer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
    timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });

    function finish(endpoint: LiveHostEndpoint | null): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      stopListening();
      signal?.removeEventListener('abort', onAbort);
      releaseDiscovery?.();
      resolve(endpoint);
    }

    releaseDiscovery = retainDiscovery();
    if (settled) {
      releaseDiscovery();
      return;
    }
    browser.query();
  });
}
