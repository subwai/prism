import type { UpdateNotice } from '#api';
import { FollowedValue } from '#mechanisms/followed-value';

/** Long enough to read the longest notice, which is the reason a check failed. */
export const UPDATE_NOTICE_SHOWN_FOR_MS = 5000;

/** What an app's updates bridge provides to the update-notice store. */
export interface UpdateNoticeSource {
  /** Subscribes to what checks for updates find; returns the unsubscribe function. */
  onNotice: (listener: (notice: UpdateNotice) => void) => () => void;
  /** Calls `listener` once an update has downloaded; returns the unsubscribe function. */
  onReady: (listener: () => void) => () => void;
  /** Tells the main process the user put off the update for this launch, if supported. */
  defer?: () => Promise<void>;
}

/** Reactive store for transient update-check notices and downloaded-update readiness. */
export interface UpdateNoticeStore {
  /** What the last check for updates found, while it shows. */
  notice: FollowedValue<UpdateNotice | null>;
  /** Hides the offer to restart into the downloaded update until the next launch. */
  putOffUpdate: () => void;
  /** Whether an update has downloaded and waits for a restart, until the user puts it off. */
  ready: FollowedValue<boolean>;
}

/**
 * Tracks transient update-check notices (auto-hidden after `UPDATE_NOTICE_SHOWN_FOR_MS`) and
 * whether a downloaded update is waiting for a restart (unless the user put it off for this
 * launch).
 */
export function createUpdateNoticeStore(getSource: () => UpdateNoticeSource): UpdateNoticeStore {
  let hiding: ReturnType<typeof setTimeout> | undefined;
  const notice = new FollowedValue<UpdateNotice | null>(null, () => {
    const stop = getSource().onNotice(showForAWhile);
    return () => {
      clearTimeout(hiding);
      hiding = undefined;
      stop();
    };
  });

  /** Shows `found`, and hides it again after `UPDATE_NOTICE_SHOWN_FOR_MS`. */
  function showForAWhile(found: UpdateNotice) {
    clearTimeout(hiding);
    hiding = setTimeout(() => {
      hiding = undefined;
      notice.show(null);
    }, UPDATE_NOTICE_SHOWN_FOR_MS);
    notice.show(found);
  }

  /** Put off until the next launch; the menu still offers to restart meanwhile. */
  let putOff = false;
  const ready = new FollowedValue(false, ({ show }) => getSource().onReady(() => show(!putOff)));

  return {
    notice,
    putOffUpdate() {
      putOff = true;
      ready.show(false);
      getSource()
        .defer?.()
        .catch(() => null);
    },
    ready,
  };
}
