import type { HostAddressUpdate } from '#photos/host-config';
import type { HostAddresses, SavedHost } from '@prism/shared';

interface KnownEndpoint {
  addresses: HostAddresses;
  port: number;
}

function sameEndpoint(first: KnownEndpoint, second: KnownEndpoint): boolean {
  return (
    first.port === second.port &&
    first.addresses.local === second.addresses.local &&
    first.addresses.custom === second.addresses.custom &&
    first.addresses.public === second.addresses.public
  );
}

/** Options for `createHostAddressSync`. */
export interface HostAddressSyncOptions {
  /** Initial endpoints for this library's host and any mirror hosts standing in for it. */
  initialHosts: readonly HostAddressUpdate[];
  /** Subscribes to changes in the saved hosts list. */
  onSavedHostsChange: (listener: (hosts: SavedHost[]) => void) => () => void;
  /** Keeps mDNS discovery running while the worker is offline; returns its release callback. */
  retainDiscovery: () => () => void;
  /** Sends changed host endpoints to the running `host-worker`. */
  sendAddressUpdates: (updates: HostAddressUpdate[]) => void;
}

/**
 * Coordinates one open `host-worker` session with main's mDNS discovery: holds a discovery lease
 * while the worker reports its host is offline, and forwards any changed addresses or ports from
 * `saved-hosts.json` to the worker so it reconnects without reloading the window.
 */
export function createHostAddressSync(options: HostAddressSyncOptions): {
  setOffline: (offline: boolean) => void;
  stop: () => void;
} {
  const known = new Map<string, KnownEndpoint>(
    options.initialHosts.map(({ addresses, hostId, port }) => [
      hostId,
      { addresses: { ...addresses }, port },
    ]),
  );
  let releaseDiscovery: (() => void) | null = null;
  let stopped = false;

  const stopSavedHosts = options.onSavedHostsChange((savedHosts) => {
    if (stopped) {
      return;
    }
    const updates: HostAddressUpdate[] = [];
    for (const saved of savedHosts) {
      const previous = known.get(saved.hostId);
      if (!previous || sameEndpoint(previous, saved)) {
        continue;
      }
      const next: KnownEndpoint = { addresses: { ...saved.addresses }, port: saved.port };
      known.set(saved.hostId, next);
      updates.push({ addresses: next.addresses, hostId: saved.hostId, port: next.port });
    }
    if (updates.length > 0) {
      options.sendAddressUpdates(updates);
    }
  });

  return {
    setOffline(offline: boolean): void {
      if (stopped) {
        return;
      }
      if (offline) {
        releaseDiscovery ??= options.retainDiscovery();
      } else {
        releaseDiscovery?.();
        releaseDiscovery = null;
      }
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      stopSavedHosts();
      releaseDiscovery?.();
      releaseDiscovery = null;
    },
  };
}
