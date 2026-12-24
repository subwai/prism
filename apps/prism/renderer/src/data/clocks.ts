import { MINUTE_MS } from '@prism/shared';
import { useSyncExternalStore } from 'react';

const SECOND_MS = 1000;

/** Calls `listener` once a second. */
function everySecond(listener: () => void) {
  const timer = setInterval(listener, SECOND_MS);
  return () => clearInterval(timer);
}

/** Calls `listener` once a minute. */
function everyMinute(listener: () => void) {
  const timer = setInterval(listener, MINUTE_MS);
  return () => clearInterval(timer);
}

function never() {
  return () => {
    // Nothing ticks, so there is no timer to stop.
  };
}

/** The time now, rounded down to `unitMs`, read again when `tick` calls. The build prerenders at 0. */
function useClock(tick: (listener: () => void) => () => void, unitMs: number): number {
  return useSyncExternalStore(
    tick,
    () => Math.floor(Date.now() / unitMs) * unitMs,
    () => 0,
  );
}

/**
 * The time now, rounded down to the minute, which moves on once a minute. The worker sends only
 * what changes, so without this "checked 5 min ago" would stay stuck while nothing else changes.
 */
export function useMinuteClock(): number {
  return useClock(everyMinute, MINUTE_MS);
}

/** The time now, rounded down to the second, which moves on once a second while `active`. */
export function useSecondClock(active: boolean): number {
  return useClock(active ? everySecond : never, SECOND_MS);
}
