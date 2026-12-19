import { timeAgo } from '#data/time-ago';
import { expect, test } from 'vitest';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

test.each([
  [30 * 1000, 'just now'],
  [5 * 60 * 1000, '5 min ago'],
  [47 * HOUR_MS, '47 h ago'],
  [3 * DAY_MS, '3 days ago'],
  [30 * DAY_MS, '30 days ago'],
  // Past about a month, in months, and past a year, in years.
  [32 * DAY_MS, '1 month ago'],
  [125 * DAY_MS, '4 months ago'],
  [364 * DAY_MS, '11 months ago'],
  [366 * DAY_MS, '1 year ago'],
  [800 * DAY_MS, '2 years ago'],
])('%i ms ago reads as “%s”', (since, text) => {
  expect(timeAgo(NOW - since, NOW)).toBe(text);
});
