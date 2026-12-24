import type { HostAppAPI, HostAppState } from '@prism/host-ipc';
import { FollowedValue } from '@prism/shared';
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

/** Follows the state Electron's main process keeps, through `api`. */
function followHostState(api: HostAppAPI): FollowedValue<HostAppState> {
  return new FollowedValue(INITIAL_STATE, (followed) => {
    const stop = api.onStateChange(followed.show);
    followed.showUnlessNewer(api.getState());
    return stop;
  });
}

const statesByApi = new WeakMap<HostAppAPI, FollowedValue<HostAppState>>();

function hostStateOf(api: HostAppAPI): FollowedValue<HostAppState> {
  let state = statesByApi.get(api);
  if (!state) {
    state = followHostState(api);
    statesByApi.set(api, state);
  }
  return state;
}

/** Subscribes a component to live `HostAppState` snapshots without `useEffect`. */
export function useHostState(api: HostAppAPI = globalThis.hostApp): HostAppState {
  const state = hostStateOf(api);
  return useSyncExternalStore(state.subscribe, () => state.current);
}

/** The time now, read again every second by one timer, however many components show it. */
const currentSecond = new FollowedValue(Date.now(), ({ show }) => {
  show(Date.now());
  const timer = setInterval(() => show(Date.now()), 1000);
  return () => clearInterval(timer);
});

function subscribeIdleClock(): () => void {
  return () => {
    // Inactive clock has no timer to tear down.
  };
}

/** Returns the current wall-clock timestamp updated once per second while `active` is true. */
export function useCurrentSecond(active: boolean): number {
  return useSyncExternalStore(
    active ? currentSecond.subscribe : subscribeIdleClock,
    () => currentSecond.current,
  );
}
