import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue, type HandOverActivity } from '@prism/shared';

/**
 * How the hand-over of this Mac's catalog to a host is going. Main runs it and says each time it
 * moves on; `null` until a hand-over has started since the app opened.
 */
const handOver = new FollowedValue<HandOverActivity | null>(null, (followed) => {
  const stop = globalThis.app.handOver.onActivity(followed.show);
  followed.showUnlessNewer(globalThis.app.handOver.activity());
  return stop;
});

/** How the hand-over to a host is going, or `null` if none has started. */
export function useHandOverActivity(): HandOverActivity | null {
  return useFollowedValue(handOver);
}
