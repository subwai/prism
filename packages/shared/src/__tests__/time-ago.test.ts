import { DAY_MS, HOUR_MS, MINUTE_MS } from '#durations';
import { timeAgo } from '#time-ago';
import { describe, expect, test } from 'vitest';

const NOW = 1_800_000_000_000;

describe('timeAgo', () => {
  test('formats durations under a minute and future timestamps as just now', () => {
    expect(timeAgo(NOW, NOW)).toBe('just now');
    expect(timeAgo(NOW + 5000, NOW)).toBe('just now');
    expect(timeAgo(NOW - (MINUTE_MS - 1), NOW)).toBe('just now');
  });

  test('formats minutes, hours, days, months, and years rounded down', () => {
    expect(timeAgo(NOW - MINUTE_MS, NOW)).toBe('1 min ago');
    expect(timeAgo(NOW - 59 * MINUTE_MS, NOW)).toBe('59 min ago');
    expect(timeAgo(NOW - HOUR_MS, NOW)).toBe('1 h ago');
    expect(timeAgo(NOW - 47 * HOUR_MS, NOW)).toBe('47 h ago');
    expect(timeAgo(NOW - 48 * HOUR_MS, NOW)).toBe('2 days ago');
    expect(timeAgo(NOW - 29 * DAY_MS, NOW)).toBe('29 days ago');
    expect(timeAgo(NOW - 31 * DAY_MS, NOW)).toBe('1 month ago');
    expect(timeAgo(NOW - 120 * DAY_MS, NOW)).toBe('3 months ago');
    expect(timeAgo(NOW - 366 * DAY_MS, NOW)).toBe('1 year ago');
    expect(timeAgo(NOW - 800 * DAY_MS, NOW)).toBe('2 years ago');
  });
});
