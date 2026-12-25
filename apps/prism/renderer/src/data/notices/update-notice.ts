import { useFollowedValue } from '#data/use-followed-value';
import { createUpdateNoticeStore, type UpdateNotice } from '@prism/shared';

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
