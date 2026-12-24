import { mergeWrittenRanges } from '#notes/applying/written-ranges';
import { MAX_CHANGED_RANGES } from '@prism/sync';
import { expect, test } from 'vitest';

test('puts ranges in file order, joins those that touch, and drops what was cut off', () => {
  const written = [
    { length: 10, offset: 95 },
    { length: 5, offset: 10 },
    { length: 5, offset: 15 },
    { length: 4, offset: 12 },
  ];
  expect(mergeWrittenRanges(written, { afterBytes: 100, beforeBytes: 120 })).toEqual([
    { length: 10, offset: 10 },
    { length: 5, offset: 95 },
  ]);
});

test('names no ranges when they don’t say how the file grew, or are too many', () => {
  const grown = { afterBytes: 200, beforeBytes: 100 };
  expect(mergeWrittenRanges([{ length: 10, offset: 0 }], grown)).toBeNull();
  const scattered = Array.from({ length: MAX_CHANGED_RANGES + 1 }, (_range, index) => ({
    length: 1,
    offset: index * 2,
  }));
  expect(mergeWrittenRanges(scattered, { afterBytes: 10_000, beforeBytes: 10_000 })).toBeNull();
});
