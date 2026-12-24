import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue, type FrameTVStatus } from '@prism/shared';

/** How showing photos on a TV is going, as main says it; `null` until main has. */
const frameTVStatus = new FollowedValue<FrameTVStatus | null>(null, (followed) => {
  // The form takes its TV from the first status it sees, so an old one mustn't show first.
  followed.show(followed.initial);
  const stop = globalThis.app.frameTV.onStatusChange(followed.show);
  followed.showUnlessNewer(globalThis.app.frameTV.status());
  return stop;
});

/** How showing photos on a TV is going, or `null` until that is known. */
export function useFrameTVStatus(): FrameTVStatus | null {
  return useFollowedValue(frameTVStatus);
}
