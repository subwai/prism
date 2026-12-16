import { type HandOverActivity, Listeners } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/**
 * How the hand-over of this Mac's catalog to a host is going. Main runs it and says each time it
 * moves on; `null` until a hand-over has started since the app opened.
 */
let activity: HandOverActivity | null = null;
/** Counts what main said, so its first answer doesn't replace a newer push. */
let version = 0;
const listeners = new Listeners();
let stopListening: (() => void) | undefined;

function show(next: HandOverActivity | null) {
  version += 1;
  activity = next;
  listeners.tell();
}

function subscribe(listener: () => void) {
  if (!stopListening) {
    stopListening = globalThis.app.handOver.onActivity(show);
    const asked = version;
    globalThis.app.handOver
      .activity()
      .then((current) => {
        if (version === asked) {
          show(current);
        }
      })
      .catch(() => null);
  }
  const stop = listeners.add(listener);
  return () => {
    stop();
    if (listeners.size === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** How the hand-over to a host is going, or `null` if none has started. */
export function useHandOverActivity(): HandOverActivity | null {
  return useSyncExternalStore(
    subscribe,
    () => activity,
    () => null,
  );
}
