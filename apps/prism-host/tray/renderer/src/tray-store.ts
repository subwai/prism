import type { HostTrayAPI, HostTrayState } from '@prism/host-tray-shared';
import { useSyncExternalStore } from 'react';

const INITIAL_STATE: HostTrayState = {
  connection: {
    kind: 'starting',
    managedByTray: false,
    message: 'Connecting to Prism Host…',
  },
  dataDir: '',
  logs: [],
  managedByTray: false,
  startOnLogin: false,
};

/** External store holding the latest `HostTrayState` synchronized from Electron main. */
interface TrayStateStore {
  getSnapshot: () => HostTrayState;
  subscribe: (listener: () => void) => () => void;
}

/** Creates an external store bound to `api` so React reads live updates via `useSyncExternalStore`. */
function createTrayStateStore(api: HostTrayAPI): TrayStateStore {
  let snapshot: HostTrayState = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let unsubscribeBridge: (() => void) | null = null;
  let loaded = false;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const applyState = (next: HostTrayState): void => {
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

const storesByApi = new WeakMap<HostTrayAPI, TrayStateStore>();

function getStoreForApi(api: HostTrayAPI): TrayStateStore {
  let store = storesByApi.get(api);
  if (!store) {
    store = createTrayStateStore(api);
    storesByApi.set(api, store);
  }
  return store;
}

/** Subscribes a component to live `HostTrayState` snapshots without `useEffect`. */
export function useTrayState(api: HostTrayAPI = globalThis.hostTray): HostTrayState {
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
