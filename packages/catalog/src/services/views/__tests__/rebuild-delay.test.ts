import { rebuildDelay } from '#services/views/rebuild-delay';
import { expect, test } from 'vitest';

test('views are made again soon after rows change, and later the longer they take after details', () => {
  expect(rebuildDelay(10, false)).toBe(500);
  expect(rebuildDelay(600, false)).toBe(1200);

  expect(rebuildDelay(10, true)).toBe(500);
  expect(rebuildDelay(600, true)).toBe(4800);
  expect(rebuildDelay(10_000, true)).toBe(30_000);
});
