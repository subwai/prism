/**
 * A hybrid logical clock (HLC) decides which of two edits came later, even when a device's own
 * clock is wrong.
 *
 * Each time is the wall clock in milliseconds plus a small counter. A device's next time is never
 * earlier than its last one: if its wall clock jumps backwards, or stands still, the counter goes
 * up instead.
 *
 * Two different devices can read the same time. The device ID then breaks the tie, so every pair
 * of edits has one fixed order on every machine.
 */

/** A moment on a hybrid logical clock. */
export interface HybridTime {
  /** The wall clock, in milliseconds since 1970, or the device's last one if that was later. */
  wallTimeMs: number;
  /** Counts up while `wallTimeMs` stays the same, so later events still read as later. */
  counter: number;
}

/** A hybrid time together with the device that read it, which breaks ties between devices. */
export interface ClockStamp {
  clock: HybridTime;
  deviceId: string;
}

/** The time a device starts from before it has read its clock once. */
export const CLOCK_START: HybridTime = { counter: 0, wallTimeMs: 0 };

/**
 * Returns the time for a new local edit: the wall clock if it has moved past `last`, otherwise
 * `last` with its counter one higher.
 */
export function nextLocalTime(last: HybridTime, wallNowMs: number): HybridTime {
  if (wallNowMs > last.wallTimeMs) {
    return { counter: 0, wallTimeMs: wallNowMs };
  }
  return { counter: last.counter + 1, wallTimeMs: last.wallTimeMs };
}

/** Orders two hybrid times: negative if `first` is earlier, positive if later, zero if equal. */
export function compareHybridTimes(first: HybridTime, second: HybridTime): number {
  if (first.wallTimeMs !== second.wallTimeMs) {
    return first.wallTimeMs - second.wallTimeMs;
  }
  return first.counter - second.counter;
}

/**
 * Orders two stamps by time, then by device ID when the times are equal. Device IDs compare by
 * their characters' codes, not by locale, so every machine orders them the same way.
 */
export function compareClockStamps(first: ClockStamp, second: ClockStamp): number {
  const byTime = compareHybridTimes(first.clock, second.clock);
  if (byTime !== 0) {
    return byTime;
  }
  if (first.deviceId === second.deviceId) {
    return 0;
  }
  return first.deviceId < second.deviceId ? -1 : 1;
}
