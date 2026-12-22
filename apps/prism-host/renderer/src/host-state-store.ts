import type { HostAppAPI, HostAppState } from '@prism/host-ipc';
import { useSyncExternalStore } from 'react';

const INITIAL_STATE: HostAppState = {
  connection: {
    kind: 'starting',
    message: 'Connecting to Prism Host…',
    startedByApp: false,
  },
  dataDir: '',
  logs: [],
  startOnLogin: false,
  startedByApp: false,
};

/** External store holding the latest `HostAppState` synchronized from Electron main. */
interface HostStateStore {
  getSnapshot: () => HostAppState;
  subscribe: (listener: () => void) => () => void;
}

/** Creates an external store bound to `api` so React reads live updates via `useSyncExternalStore`. */
function createHostStateStore(api: HostAppAPI): HostStateStore {
  let snapshot: HostAppState = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let unsubscribeBridge: (() => void) | null = null;
  let loaded = false;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const applyState = (next: HostAppState): void => {
    snapshot = next;
    notify();
  };

  const ensureConnected = (): void => {
    if (unsubscribeBridge === null) {
      unsubscribeBridge = api.onStateChange(applyState);
    }
    if (!loaded) {
      loaded = true;
      api
        .getState()
        .then(applyState)
        .catch(() => {
          loaded = false;
        });
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      ensureConnected();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && unsubscribeBridge !== null) {
          unsubscribeBridge();
          unsubscribeBridge = null;
          loaded = false;
        }
      };
    },
  };
}

const storesByApi = new WeakMap<HostAppAPI, HostStateStore>();

function getStoreForApi(api: HostAppAPI): HostStateStore {
  let store = storesByApi.get(api);
  if (!store) {
    store = createHostStateStore(api);
    storesByApi.set(api, store);
  }
  return store;
}

/** Subscribes a component to live `HostAppState` snapshots without `useEffect`. */
export function useHostState(api: HostAppAPI = globalThis.hostApp): HostAppState {
  const store = getStoreForApi(api);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

let currentSecondMs = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockTimer === null) {
    currentSecondMs = Date.now();
    clockTimer = setInterval(() => {
      currentSecondMs = Date.now();
      for (const notify of clockListeners) {
        notify();
      }
    }, 1000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

function subscribeIdleClock(): () => void {
  return () => {
    // Inactive clock has no timer to tear down.
  };
}

function getClockSnapshot(): number {
  return currentSecondMs;
}

/** Returns the current wall-clock timestamp updated once per second while `active` is true. */
export function useCurrentSecond(active: boolean): number {
  return useSyncExternalStore(active ? subscribeClock : subscribeIdleClock, getClockSnapshot);
}
