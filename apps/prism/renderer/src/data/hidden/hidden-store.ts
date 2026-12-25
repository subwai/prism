import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue, type HiddenLockStatus, Listeners } from '@prism/shared';

/** Default status before the main process reports the library's hidden-folder state. */
const INITIAL_HIDDEN_STATUS: HiddenLockStatus = {
  hasCode: false,
  hasHiddenFolders: false,
  hiddenFolders: [],
  method: 'system',
  systemAuthAvailable: true,
  systemAuthLabel: 'Touch ID or Mac Password',
  unlocked: false,
};

/** What happened when hidden folders switched between locked and unlocked. */
export type HiddenLockTransition =
  | { kind: 'locked'; hiddenFolders: readonly string[] }
  | { kind: 'unlocked' };

function sameHiddenStatus(left: HiddenLockStatus, right: HiddenLockStatus): boolean {
  return (
    left.hasCode === right.hasCode &&
    left.hasHiddenFolders === right.hasHiddenFolders &&
    left.method === right.method &&
    left.systemAuthAvailable === right.systemAuthAvailable &&
    left.systemAuthLabel === right.systemAuthLabel &&
    left.unlocked === right.unlocked &&
    left.hiddenFolders.length === right.hiddenFolders.length &&
    left.hiddenFolders.every((id, index) => id === right.hiddenFolders[index])
  );
}

const lockTransitions = new Listeners<HiddenLockTransition>();
// Kept only while unlocked: main strips hidden folder IDs as soon as it locks, so we remember
// them here just long enough to leave a folder that became hidden on lock.
let lastKnownHidden: readonly string[] = [];

/**
 * Live hidden-folder lock status from the main process. Always starts locked and never holds
 * hidden folder IDs while locked.
 */
const hiddenStatus = new FollowedValue<HiddenLockStatus>(INITIAL_HIDDEN_STATUS, (followed) => {
  let active = true;
  let gotLiveChange = false;
  lastKnownHidden = [];
  if (!sameHiddenStatus(followed.current, INITIAL_HIDDEN_STATUS)) {
    followed.show(INITIAL_HIDDEN_STATUS);
  }
  const update = (next: HiddenLockStatus) => {
    if (!active) {
      return;
    }
    const previous = followed.current;
    if (next.unlocked) {
      lastKnownHidden = next.hiddenFolders;
    }
    if (!sameHiddenStatus(previous, next)) {
      followed.show(next);
    }
    if (previous.unlocked && !next.unlocked) {
      const hiddenFolders = lastKnownHidden;
      lastKnownHidden = [];
      lockTransitions.tell({ hiddenFolders, kind: 'locked' });
    } else if (!previous.unlocked && next.unlocked) {
      lockTransitions.tell({ kind: 'unlocked' });
    }
  };
  const stop = globalThis.app.hidden.onStatusChange((next) => {
    gotLiveChange = true;
    update(next);
  });
  globalThis.app.hidden
    .getStatus()
    .then((next) => {
      if (!gotLiveChange) {
        update(next);
      }
    })
    .catch(() => null);
  return () => {
    active = false;
    lastKnownHidden = [];
    stop();
  };
});

/** Reads the current hidden-folder lock status, re-rendering only when it changes. */
export function useHiddenStatus(): HiddenLockStatus {
  return useFollowedValue(hiddenStatus);
}

/**
 * Calls `listener` whenever hidden folders transition between locked and unlocked (including
 * automatic lock from OS sleep or screen lock), carrying the folders that just became hidden on
 * lock. Returns an unsubscribe function.
 */
export function onHiddenLockTransition(
  listener: (transition: HiddenLockTransition) => void,
): () => void {
  const stopFollowing = hiddenStatus.subscribe(() => null);
  const stopListening = lockTransitions.add(listener);
  return () => {
    stopListening();
    stopFollowing();
  };
}

/** Whether `folderId` is explicitly marked hidden (always false while locked). */
export function isDirectlyHidden(status: HiddenLockStatus, folderId: string): boolean {
  return status.unlocked && status.hiddenFolders.includes(folderId);
}
