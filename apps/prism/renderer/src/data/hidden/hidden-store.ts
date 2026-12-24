import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue, type HiddenLockStatus } from '@prism/shared';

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

/**
 * Live hidden-folder lock status from the main process. Always starts locked and never holds
 * hidden folder IDs while locked.
 */
const hiddenStatus = new FollowedValue<HiddenLockStatus>(INITIAL_HIDDEN_STATUS, (followed) => {
  if (!sameHiddenStatus(followed.current, INITIAL_HIDDEN_STATUS)) {
    followed.show(INITIAL_HIDDEN_STATUS);
  }
  const update = (next: HiddenLockStatus) => {
    if (!sameHiddenStatus(followed.current, next)) {
      followed.show(next);
    }
  };
  const stop = globalThis.app.hidden.onStatusChange(update);
  globalThis.app.hidden
    .getStatus()
    .then((next) => update(next))
    .catch(() => null);
  return stop;
});

/** Reads the current hidden-folder lock status, re-rendering only when it changes. */
export function useHiddenStatus(): HiddenLockStatus {
  return useFollowedValue(hiddenStatus);
}

/** Whether `folderId` is explicitly marked hidden (always false while locked). */
export function isDirectlyHidden(status: HiddenLockStatus, folderId: string): boolean {
  return status.unlocked && status.hiddenFolders.includes(folderId);
}
