/**
 * A hybrid logical clock (HLC) decides which of two edits came later, even when a device's own
 * clock is wrong.
 *
 * Each time is the wall clock in milliseconds plus a small counter. A device's next time is never
 * earlier than its last one: if its wall clock jumps backwards, or stands still, the counter goes
 * up instead. When a device receives a time from another device that is ahead of its own, it moves
 * its clock up to that time, so anything it does next counts as later than what it has seen.
 *
 * Two different devices can read the same time. The device ID then breaks the tie, so every pair
 * of edits has one fixed order on every machine.
 */

/** A moment on a hybrid logical clock. */
export interface HybridTime {
  /** The wall clock, in milliseconds since 1970, or the latest one seen if that was later. */
  wallTimeMs: number;
  /** Counts up while `wallTimeMs` stays the same, so later events still read as later. */
  counter: number;
}

/** A hybrid time together with the device that read it, which breaks ties between devices. */
export interface ClockStamp {
  clock: HybridTime;
  deviceId: string;
}

/** A received time more than a day ahead of the local wall clock is refused. */
export const MAX_CLOCK_AHEAD_MS = 24 * 60 * 60 * 1000;

/** The time a device starts from before it has read its clock once. */
export const CLOCK_START: HybridTime = { counter: 0, wallTimeMs: 0 };

export type ReceivedTimeResult =
  /** The time was taken in; `clock` is the device's new latest time. */
  | { clock: HybridTime; kind: 'accepted' }
  /**
   * The time is too far ahead of this device's wall clock to trust: the other device's clock is
   * probably wrong. Nothing changed; the caller shows it rather than moving every later edit into
   * the future.
   */
  | { aheadByMs: number; kind: 'too-far-ahead'; maxAheadMs: number };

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

/**
 * Takes in a time received from another device, such as a note's, and returns this device's new
 * latest time: later than both `last` and `received`, so the next local edit counts as later.
 * Refuses a received time more than `MAX_CLOCK_AHEAD_MS` ahead of the local wall clock.
 */
export function acceptReceivedTime(options: {
  last: HybridTime;
  received: HybridTime;
  wallNowMs: number;
}): ReceivedTimeResult {
  const { last, received, wallNowMs } = options;
  const aheadByMs = received.wallTimeMs - wallNowMs;
  if (aheadByMs > MAX_CLOCK_AHEAD_MS) {
    return { aheadByMs, kind: 'too-far-ahead', maxAheadMs: MAX_CLOCK_AHEAD_MS };
  }

  const wallTimeMs = Math.max(last.wallTimeMs, received.wallTimeMs, wallNowMs);
  return {
    clock: { counter: nextCounter(last, received, wallTimeMs), wallTimeMs },
    kind: 'accepted',
  };
}

/**
 * The counter to pair with `wallTimeMs`: one past the highest counter already used at that wall
 * time, or zero when the wall time is new to both clocks.
 */
function nextCounter(last: HybridTime, received: HybridTime, wallTimeMs: number): number {
  const countersAtThisTime = [last, received]
    .filter((time) => time.wallTimeMs === wallTimeMs)
    .map((time) => time.counter);
  if (countersAtThisTime.length === 0) {
    return 0;
  }
  return Math.max(...countersAtThisTime) + 1;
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
