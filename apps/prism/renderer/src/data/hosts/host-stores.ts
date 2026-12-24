import { useFollowedValue } from '#data/use-followed-value';
import { type DiscoveredHost, FollowedValue, type SavedHost } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/** Snapshot of paired Prism Hosts saved on this computer. */
export interface SavedHostsSnapshot {
  hosts: SavedHost[];
  /** Whether the initial read from main has settled. */
  loaded: boolean;
}

function loadedHosts(hosts: SavedHost[]): SavedHostsSnapshot {
  return { hosts, loaded: true };
}

const savedHosts = new FollowedValue<SavedHostsSnapshot>(
  { hosts: [], loaded: false },
  (followed) => {
    followed.show(followed.initial);
    const { hosts } = globalThis.app;
    const stop = hosts.onSavedHostsChange((saved) => followed.show(loadedHosts(saved)));
    // If they can't be read, none show, rather than a list that loads forever.
    followed.showUnlessNewer(
      hosts
        .savedHosts()
        .catch(() => [])
        .then(loadedHosts),
    );
    return stop;
  },
);

/** Paired Prism Hosts saved on this computer, updating live as hosts are paired or edited. */
export function useSavedHosts(): SavedHostsSnapshot {
  return useFollowedValue(savedHosts);
}

/** Hosts found on the local network through mDNS, which main looks for only while this follows. */
const discoveredHosts = new FollowedValue<DiscoveredHost[]>([], (followed) => {
  followed.show(followed.initial);
  const { hosts } = globalThis.app;
  const stop = hosts.onDiscoveredHostsChange(followed.show);
  hosts.startDiscovery().catch(() => null);
  followed.showUnlessNewer(hosts.discoveredHosts());
  return () => {
    stop();
    hosts.stopDiscovery().catch(() => null);
  };
});

function subscribeNever(): () => void {
  return () => {
    // Inactive: no mDNS discovery needed.
  };
}

/**
 * Prism Hosts discovered on the local network through mDNS. Starts discovery while at least one
 * mounted component passes `active: true` and stops discovery once none remain.
 */
export function useDiscoveredHosts(active = true): DiscoveredHost[] {
  return useSyncExternalStore(
    active ? discoveredHosts.subscribe : subscribeNever,
    () => (active ? discoveredHosts.current : discoveredHosts.initial),
    () => discoveredHosts.initial,
  );
}
