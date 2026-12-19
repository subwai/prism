import { Listeners } from '@prism/shared';
import { useSyncExternalStore } from 'react';

/**
 * Whether background work is paused in every library. The main process holds the one switch and
 * says when it changes, whether the menu or a window changed it. A pause asked for here shows at
 * once, and goes back if the main process fails to take it.
 */
let paused = false;
const listeners = new Listeners();
let stopListening: (() => void) | undefined;

function show(now: boolean) {
  paused = now;
  listeners.tell();
}

function subscribe(listener: () => void) {
  if (!stopListening) {
    // Main says what it holds as soon as this listens.
    paused = false;
    stopListening = globalThis.app.photos.onBackgroundWorkPaused(show);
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

/** Whether background work is paused. The build prerenders it unpaused. */
export function useBackgroundWorkPaused(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => paused,
    () => false,
  );
}

/** Pauses or resumes background work in every library, showing the change at once. */
export function pauseBackgroundWork(now: boolean): void {
  const before = paused;
  show(now);
  globalThis.app.photos.pauseBackgroundWork(now).catch(() => show(before));
}
