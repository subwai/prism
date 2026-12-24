import { type AppAPI, Listeners, type UpdateNotice } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/** Long enough to read the longest notice, which is the reason a check failed. */
export const UPDATE_NOTICE_SHOWN_FOR_MS = 5000;

/**
 * Tracks transient update-check notices (auto-hidden after `UPDATE_NOTICE_SHOWN_FOR_MS`) and
 * whether a downloaded update is waiting for a restart (unless the user put it off for this
 * launch).
 */
export function createUpdateNoticeStore(getUpdates: () => AppAPI['updates']) {
  let current: UpdateNotice | null = null;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  const noticeListeners = new Listeners();
  let stopListeningNotice: (() => void) | undefined;

  function show(notice: UpdateNotice | null) {
    current = notice;
    noticeListeners.tell();
  }

  /** Shows `notice`, and hides it again after `UPDATE_NOTICE_SHOWN_FOR_MS`. */
  function showForAWhile(notice: UpdateNotice) {
    clearTimeout(hiding);
    hiding = setTimeout(() => show(null), UPDATE_NOTICE_SHOWN_FOR_MS);
    show(notice);
  }

  let ready = false;
  const readyListeners = new Listeners();
  let stopListeningReady: (() => void) | undefined;
  /** Put off until the next launch; the menu still offers to restart meanwhile. */
  let putOff = false;

  function setReady(next: boolean) {
    ready = next;
    readyListeners.tell();
  }

  return {
    getNotice: () => current,
    getReady: () => ready,
    /** Hides the offer to restart into the downloaded update until the next launch. */
    putOffUpdate() {
      putOff = true;
      setReady(false);
    },
    subscribeNotice(listener: () => void) {
      // The window listens to the main process while anything shows the notice, which the browser
      // does for as long as the window is open.
      stopListeningNotice ??= getUpdates().onNotice(showForAWhile);
      const remove = noticeListeners.add(listener);
      return () => {
        remove();
        if (noticeListeners.size === 0) {
          stopListeningNotice?.();
          stopListeningNotice = undefined;
        }
      };
    },
    subscribeReady(listener: () => void) {
      stopListeningReady ??= getUpdates().onReady(() => setReady(!putOff));
      const remove = readyListeners.add(listener);
      return () => {
        remove();
        if (readyListeners.size === 0) {
          stopListeningReady?.();
          stopListeningReady = undefined;
        }
      };
    },
  };
}

const store = createUpdateNoticeStore(() => globalThis.app.updates);

/** What the last check for updates the user asked for found, for a few seconds after. */
export function useUpdateNotice(): UpdateNotice | null {
  return useSyncExternalStore(store.subscribeNotice, store.getNotice);
}

/** Hides the offer to restart into the downloaded update until the next launch. */
export function putOffUpdate(): void {
  store.putOffUpdate();
}

/** Whether a downloaded update waits for the user to restart into it. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(store.subscribeReady, store.getReady);
}
