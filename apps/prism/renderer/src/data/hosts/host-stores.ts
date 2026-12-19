import { type DiscoveredHost, Listeners, type SavedHost } from '@prism/shared';
import { useSyncExternalStore } from 'react';

const SECOND_MS = 1000;

// ---------------------------------------------------------------------------
// Saved hosts store
// ---------------------------------------------------------------------------

/** Snapshot of paired Prism Hosts saved on this computer. */
export interface SavedHostsSnapshot {
  hosts: SavedHost[];
  /** Whether the initial read from main has settled. */
  loaded: boolean;
}

const EMPTY_SAVED: SavedHostsSnapshot = { hosts: [], loaded: false };

let savedSnapshot: SavedHostsSnapshot = EMPTY_SAVED;
let savedVersion = 0;
const savedListeners = new Listeners();
let stopSaved: (() => void) | undefined;

function setSavedHosts(hosts: SavedHost[]) {
  savedVersion += 1;
  savedSnapshot = { hosts, loaded: true };
  savedListeners.tell();
}

function subscribeSavedHosts(listener: () => void) {
  if (!stopSaved) {
    savedSnapshot = EMPTY_SAVED;
    const loadVersion = savedVersion;
    stopSaved = globalThis.app.hosts.onSavedHostsChange(setSavedHosts);
    globalThis.app.hosts
      .savedHosts()
      .then((hosts) => {
        // Ignore the initial fetch if a newer live push already arrived or everyone unsubscribed.
        if (stopSaved && savedVersion === loadVersion) {
          setSavedHosts(hosts);
        }
      })
      .catch(() => {
        if (stopSaved && savedVersion === loadVersion) {
          setSavedHosts([]);
        }
      });
  }
  const remove = savedListeners.add(listener);
  return () => {
    remove();
    if (savedListeners.size === 0) {
      stopSaved?.();
      stopSaved = undefined;
    }
  };
}

/** Paired Prism Hosts saved on this computer, updating live as hosts are paired or edited. */
export function useSavedHosts(): SavedHostsSnapshot {
  return useSyncExternalStore(
    subscribeSavedHosts,
    () => savedSnapshot,
    () => EMPTY_SAVED,
  );
}

// ---------------------------------------------------------------------------
// Discovered hosts store (ref-counted mDNS discovery)
// ---------------------------------------------------------------------------

const EMPTY_DISCOVERED: DiscoveredHost[] = [];

let discoveredSnapshot: DiscoveredHost[] = EMPTY_DISCOVERED;
let discoveredVersion = 0;
const discoveredListeners = new Listeners();
let stopDiscovered: (() => void) | undefined;

function setDiscoveredHosts(hosts: DiscoveredHost[]) {
  discoveredVersion += 1;
  discoveredSnapshot = hosts;
  discoveredListeners.tell();
}

function subscribeDiscoveredHosts(listener: () => void) {
  if (!stopDiscovered) {
    discoveredSnapshot = EMPTY_DISCOVERED;
    const loadVersion = discoveredVersion;
    stopDiscovered = globalThis.app.hosts.onDiscoveredHostsChange(setDiscoveredHosts);
    globalThis.app.hosts.startDiscovery().catch(() => null);
    globalThis.app.hosts
      .discoveredHosts()
      .then((hosts) => {
        if (stopDiscovered && discoveredVersion === loadVersion) {
          setDiscoveredHosts(hosts);
        }
      })
      .catch(() => null);
  }
  const remove = discoveredListeners.add(listener);
  return () => {
    remove();
    if (discoveredListeners.size === 0) {
      stopDiscovered?.();
      stopDiscovered = undefined;
      globalThis.app.hosts.stopDiscovery().catch(() => null);
    }
  };
}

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
    active ? subscribeDiscoveredHosts : subscribeNever,
    () => (active ? discoveredSnapshot : EMPTY_DISCOVERED),
    () => EMPTY_DISCOVERED,
  );
}

// ---------------------------------------------------------------------------
// Live 1-second clock for pairing window countdowns
// ---------------------------------------------------------------------------

function subscribeSeconds(listener: () => void) {
  const timer = setInterval(listener, SECOND_MS);
  return () => clearInterval(timer);
}

/** Current time rounded down to the second, ticking while `active` is true. */
export function useSecondClock(active: boolean): number {
  return useSyncExternalStore(
    active ? subscribeSeconds : subscribeNever,
    () => Math.floor(Date.now() / SECOND_MS) * SECOND_MS,
    () => 0,
  );
}
