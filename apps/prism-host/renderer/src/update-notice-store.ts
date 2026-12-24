import type { HostAppAPI, UpdateNotice } from '@prism/host-ipc';
import { FollowedValue } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/** Long enough to read the longest notice, which is the reason a check failed. */
export const UPDATE_NOTICE_SHOWN_FOR_MS = 5000;

/**
 * Tracks transient update-check notices (auto-hidden after `UPDATE_NOTICE_SHOWN_FOR_MS`) and
 * whether a downloaded update is waiting for a restart (unless the user put it off for this
 * launch).
 */
export function createHostUpdateNoticeStore(updates: HostAppAPI['updates']) {
  let hiding: ReturnType<typeof setTimeout> | undefined;
  const notice = new FollowedValue<UpdateNotice | null>(null, () => {
    const stop = updates.onNotice(showForAWhile);
    return () => {
      clearTimeout(hiding);
      stop();
    };
  });

  /** Shows `found`, and hides it again after `UPDATE_NOTICE_SHOWN_FOR_MS`. */
  function showForAWhile(found: UpdateNotice) {
    clearTimeout(hiding);
    hiding = setTimeout(() => notice.show(null), UPDATE_NOTICE_SHOWN_FOR_MS);
    notice.show(found);
  }

  /** Put off until the next launch; the menu bar still offers to restart meanwhile. */
  let putOff = false;
  const ready = new FollowedValue(false, ({ show }) => updates.onReady(() => show(!putOff)));

  return {
    /** What the last check for updates found, while it shows. */
    notice,
    /** Hides the offer to restart into the downloaded update until the next launch. */
    putOffUpdate() {
      putOff = true;
      ready.show(false);
      updates.defer().catch(() => null);
    },
    /** Whether an update has downloaded and waits for a restart, until the user puts it off. */
    ready,
  };
}

type HostUpdateNoticeStore = ReturnType<typeof createHostUpdateNoticeStore>;
const storesByApi = new WeakMap<HostAppAPI, HostUpdateNoticeStore>();

function updateStoreOf(api: HostAppAPI): HostUpdateNoticeStore {
  let store = storesByApi.get(api);
  if (!store) {
    store = createHostUpdateNoticeStore(api.updates);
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
