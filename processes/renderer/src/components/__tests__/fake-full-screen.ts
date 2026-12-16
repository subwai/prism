import type { AppAPI } from '@prism/shared';

/** Unsubscribes from what the fake window never sends. */
function unsubscribe() {
  // Nothing to stop.
}

/** A window that goes full screen, or leaves it, as soon as it is asked to. */
export function fakeFullScreen(): AppAPI['fullScreen'] {
  let fullScreen = false;
  return {
    onChange: () => unsubscribe,
    set(next) {
      const changed = next !== fullScreen;
      fullScreen = next;
      return Promise.resolve(changed);
    },
  };
}
