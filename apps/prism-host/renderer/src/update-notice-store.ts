import type { HostAppAPI, UpdateNotice } from '@prism/host-ipc';
import { createUpdateNoticeStore, type UpdateNoticeStore } from '@prism/shared';
import { useSyncExternalStore } from 'react';

const storesByApi = new WeakMap<HostAppAPI, UpdateNoticeStore>();

function updateStoreOf(api: HostAppAPI): UpdateNoticeStore {
  let store = storesByApi.get(api);
  if (!store) {
    store = createUpdateNoticeStore(() => api.updates);
    storesByApi.set(api, store);
  }
  return store;
}

/** What the last check for updates the user asked for found, for a few seconds after. */
export function useHostUpdateNotice(api: HostAppAPI = globalThis.hostApp): UpdateNotice | null {
  const { notice } = updateStoreOf(api);
  return useSyncExternalStore(notice.subscribe, () => notice.current);
}

/** Hides the offer to restart into the downloaded update until the next launch. */
export function putOffHostUpdate(api: HostAppAPI = globalThis.hostApp): void {
  updateStoreOf(api).putOffUpdate();
}

/** Whether a downloaded update waits for the user to restart into it. */
export function useHostUpdateReady(api: HostAppAPI = globalThis.hostApp): boolean {
  const { ready } = updateStoreOf(api);
  return useSyncExternalStore(ready.subscribe, () => ready.current);
}
