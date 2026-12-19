import { siteCountFields, siteCountMinimumLabel } from '#data/site-counts';
import { expect, test } from 'vitest';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const HOUR_MS = 60 * 60 * 1000;

test('the Info panel lists each count a file has, and when they were counted', () => {
  expect(
    siteCountFields({ countedMs: NOW - 5 * HOUR_MS, likeCount: 1, viewCount: 20 }, NOW),
  ).toEqual([
    { name: 'Likes', value: '1' },
    { name: 'Views', value: '20' },
    { name: 'Likes per View', value: '5 per 100 views' },
    { name: 'Counted', value: '5 h ago' },
  ]);
  // Likes per view needs views to divide by.
  expect(siteCountFields({ countedMs: NOW, likeCount: 3, viewCount: 0 }, NOW)).toEqual([
    { name: 'Likes', value: '3' },
    { name: 'Views', value: '0' },
    { name: 'Counted', value: 'just now' },
  ]);
});

test('a filter’s minimums read as how much at least', () => {
  expect(siteCountMinimumLabel('views', '10000')).toBe('≥ 10,000 views');
  expect(siteCountMinimumLabel('likes', '10')).toBe('≥ 10 likes');
  expect(siteCountMinimumLabel('approval', '99')).toBe('≥ 99% approval');
  expect(siteCountMinimumLabel('likesPerView', '0.01')).toBe('≥ 1 like per 100 views');
});
