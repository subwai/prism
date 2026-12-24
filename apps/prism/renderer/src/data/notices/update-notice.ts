import { useFollowedValue } from '#data/use-followed-value';
import { type AppAPI, FollowedValue, type UpdateNotice } from '@prism/shared';

/** Long enough to read the longest notice, which is the reason a check failed. */
export const UPDATE_NOTICE_SHOWN_FOR_MS = 5000;

/**
 * Tracks transient update-check notices (auto-hidden after `UPDATE_NOTICE_SHOWN_FOR_MS`) and
 * whether a downloaded update is waiting for a restart (unless the user put it off for this
 * launch).
 */
export function createUpdateNoticeStore(getUpdates: () => AppAPI['updates']) {
  const notice = new FollowedValue<UpdateNotice | null>(null, () =>
    getUpdates().onNotice(showForAWhile),
  );
  let hiding: ReturnType<typeof setTimeout> | undefined;

  /** Shows `found`, and hides it again after `UPDATE_NOTICE_SHOWN_FOR_MS`. */
  function showForAWhile(found: UpdateNotice) {
    clearTimeout(hiding);
    hiding = setTimeout(() => notice.show(null), UPDATE_NOTICE_SHOWN_FOR_MS);
    notice.show(found);
  }

  /** Put off until the next launch; the menu still offers to restart meanwhile. */
  let putOff = false;
  const ready = new FollowedValue(false, ({ show }) => getUpdates().onReady(() => show(!putOff)));

  return {
    /** What the last check for updates found, while it shows. */
    notice,
    /** Hides the offer to restart into the downloaded update until the next launch. */
    putOffUpdate() {
      putOff = true;
      ready.show(false);
    },
    /** Whether an update has downloaded and waits for a restart, until the user puts it off. */
    ready,
  };
}

const store = createUpdateNoticeStore(() => globalThis.app.updates);

/** What the last check for updates the user asked for found, for a few seconds after. */
export function useUpdateNotice(): UpdateNotice | null {
  return useFollowedValue(store.notice);
}

/** Hides the offer to restart into the downloaded update until the next launch. */
export function putOffUpdate(): void {
  store.putOffUpdate();
}

/** Whether a downloaded update waits for the user to restart into it. */
export function useUpdateReady(): boolean {
  return useFollowedValue(store.ready);
}
