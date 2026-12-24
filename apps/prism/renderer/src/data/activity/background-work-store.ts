import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue } from '@prism/shared';

/**
 * Whether background work is paused in every library. The main process holds the one switch and
 * says when it changes, whether the menu or a window changed it. A pause asked for here shows at
 * once, and goes back if the main process fails to take it.
 */
const paused = new FollowedValue(false, ({ initial, show }) => {
  // Main says what it holds as soon as this listens.
  show(initial);
  return globalThis.app.photos.onBackgroundWorkPaused(show);
});

/** Whether background work is paused. The build prerenders it unpaused. */
export function useBackgroundWorkPaused(): boolean {
  return useFollowedValue(paused);
}

/** Pauses or resumes background work in every library, showing the change at once. */
export function pauseBackgroundWork(now: boolean): void {
  const before = paused.current;
  paused.show(now);
  globalThis.app.photos.pauseBackgroundWork(now).catch(() => paused.show(before));
}
