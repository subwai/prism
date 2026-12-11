import {
  acceptReceivedTime,
  CLOCK_START,
  compareClockStamps,
  compareHybridTimes,
  type HybridTime,
  MAX_CLOCK_AHEAD_MS,
  nextLocalTime,
} from '#clock';
import { describe, expect, it } from 'vitest';

const NOON = Date.UTC(2026, 11, 10, 12);

describe('nextLocalTime', () => {
  it('follows the wall clock while it moves forward', () => {
    const first = nextLocalTime(CLOCK_START, NOON);
    const second = nextLocalTime(first, NOON + 5);

    expect(first).toEqual({ counter: 0, wallTimeMs: NOON });
    expect(second).toEqual({ counter: 0, wallTimeMs: NOON + 5 });
  });

  it('never goes backwards when the wall clock stands still or jumps back', () => {
    const wallReadings = [NOON, NOON, NOON - 60_000, NOON - 3_600_000, NOON + 1, NOON];
    const times: HybridTime[] = [];
    let last = CLOCK_START;
    for (const wallNowMs of wallReadings) {
      last = nextLocalTime(last, wallNowMs);
      times.push(last);
    }

    for (let index = 1; index < times.length; index += 1) {
      const previous = times[index - 1] ?? CLOCK_START;
      const current = times[index] ?? CLOCK_START;
      expect(compareHybridTimes(current, previous)).toBeGreaterThan(0);
    }
    expect(times[3]).toEqual({ counter: 3, wallTimeMs: NOON });
    expect(times[5]).toEqual({ counter: 1, wallTimeMs: NOON + 1 });
  });
});

describe('acceptReceivedTime', () => {
  it('moves up to a received time that is ahead, so the next local edit counts as later', () => {
    const last = { counter: 0, wallTimeMs: NOON };
    const received = { counter: 4, wallTimeMs: NOON + 30_000 };

    const result = acceptReceivedTime({ last, received, wallNowMs: NOON + 10 });
    expect(result).toEqual({ clock: { counter: 5, wallTimeMs: NOON + 30_000 }, kind: 'accepted' });
    if (result.kind !== 'accepted') {
      return;
    }

    const nextEdit = nextLocalTime(result.clock, NOON + 20);
    expect(compareHybridTimes(nextEdit, received)).toBeGreaterThan(0);
  });

  it('stays ahead of its own last time when the received time is older', () => {
    const last = { counter: 2, wallTimeMs: NOON + 100 };
    const received = { counter: 9, wallTimeMs: NOON - 5000 };

    expect(acceptReceivedTime({ last, received, wallNowMs: NOON })).toEqual({
      clock: { counter: 3, wallTimeMs: NOON + 100 },
      kind: 'accepted',
    });
  });

  it('takes the wall clock when it is ahead of both times', () => {
    const last = { counter: 2, wallTimeMs: NOON };
    const received = { counter: 9, wallTimeMs: NOON + 1 };

    expect(acceptReceivedTime({ last, received, wallNowMs: NOON + 50 })).toEqual({
      clock: { counter: 0, wallTimeMs: NOON + 50 },
      kind: 'accepted',
    });
  });

  it('uses the higher counter when both clocks are at the same wall time', () => {
    const last = { counter: 7, wallTimeMs: NOON };
    const received = { counter: 3, wallTimeMs: NOON };

    expect(acceptReceivedTime({ last, received, wallNowMs: NOON - 1 })).toEqual({
      clock: { counter: 8, wallTimeMs: NOON },
      kind: 'accepted',
    });
  });

  it('accepts a time exactly a day ahead', () => {
    const received = { counter: 0, wallTimeMs: NOON + MAX_CLOCK_AHEAD_MS };

    const result = acceptReceivedTime({ last: CLOCK_START, received, wallNowMs: NOON });
    expect(result.kind).toBe('accepted');
  });

  it('refuses a time more than a day ahead, and leaves the clock as it was', () => {
    const last = { counter: 1, wallTimeMs: NOON };
    const received = { counter: 0, wallTimeMs: NOON + MAX_CLOCK_AHEAD_MS + 1 };

    expect(acceptReceivedTime({ last, received, wallNowMs: NOON })).toEqual({
      aheadByMs: MAX_CLOCK_AHEAD_MS + 1,
      kind: 'too-far-ahead',
      maxAheadMs: MAX_CLOCK_AHEAD_MS,
    });
  });
});

describe('compareClockStamps', () => {
  it('orders by wall time, then counter, then device ID', () => {
    const early = { clock: { counter: 9, wallTimeMs: NOON }, deviceId: 'zeta' };
    const later = { clock: { counter: 0, wallTimeMs: NOON + 1 }, deviceId: 'alpha' };
    const sameTimeA = { clock: { counter: 1, wallTimeMs: NOON }, deviceId: 'alpha' };
    const sameTimeB = { clock: { counter: 1, wallTimeMs: NOON }, deviceId: 'beta' };

    expect(compareClockStamps(early, later)).toBeLessThan(0);
    expect(compareClockStamps(sameTimeA, sameTimeB)).toBeLessThan(0);
    expect(compareClockStamps(sameTimeB, sameTimeA)).toBeGreaterThan(0);
    expect(compareClockStamps(sameTimeA, { ...sameTimeA })).toBe(0);
  });

  it('compares device IDs by character code, not by locale', () => {
    const upper = { clock: { counter: 0, wallTimeMs: NOON }, deviceId: 'Z' };
    const lower = { clock: { counter: 0, wallTimeMs: NOON }, deviceId: 'a' };

    // 'Z' (90) sorts before 'a' (97) by code, though most locales put 'a' first.
    expect(compareClockStamps(upper, lower)).toBeLessThan(0);
  });
});
