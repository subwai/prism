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

/** What happened when hidden folders switched between locked and unlocked. */
export type HiddenLockTransition =
  | { kind: 'locked'; hiddenFolders: readonly string[] }
  | { kind: 'unlocked' };

/**
 * Live hidden-folder lock status from the main process. Always starts locked and never holds
 * hidden folder IDs while locked or unsubscribed.
 */
const hiddenStatus = new FollowedValue<HiddenLockStatus>(INITIAL_HIDDEN_STATUS, (followed) => {
  const stop = globalThis.app.hidden.onStatusChange(followed.show);
  followed.showUnlessNewer(globalThis.app.hidden.getStatus());
  return () => {
    stop();
    followed.show(INITIAL_HIDDEN_STATUS);
  };
});

/** Reads the current hidden-folder lock status. */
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
  let previous = hiddenStatus.current;
  return hiddenStatus.subscribe(() => {
    const next = hiddenStatus.current;
    const { hiddenFolders, unlocked: wasUnlocked } = previous;
    previous = next;
    if (wasUnlocked && !next.unlocked) {
      listener({ hiddenFolders, kind: 'locked' });
    } else if (!wasUnlocked && next.unlocked) {
      listener({ kind: 'unlocked' });
    }
  });
}

/** Whether `folderId` is explicitly marked hidden (always false while locked). */
export function isDirectlyHidden(status: HiddenLockStatus, folderId: string): boolean {
  return status.unlocked && status.hiddenFolders.includes(folderId);
}
