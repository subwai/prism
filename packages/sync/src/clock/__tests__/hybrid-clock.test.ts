import {
  CLOCK_START,
  compareClockStamps,
  compareHybridTimes,
  type HybridTime,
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
