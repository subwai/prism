import { nextBatchSize } from '#photos/worker/views/details-batch-size';
import { expect, test } from 'vitest';

test('the first batch, or one after a wait, is 64 photos', () => {
  expect(nextBatchSize(null)).toBe(64);
});

test('a batch is about one second of reading at the speed of the last', () => {
  // 64 photos in 0.4 s is 160 a second.
  expect(nextBatchSize({ ms: 400, photos: 64 })).toBe(160);
});

test('on a slow share, a batch stays at 64 photos, so photos just shown wait no longer', () => {
  // 12 at a time, at about 475 ms a photo, is about 25 a second.
  expect(nextBatchSize({ ms: 2500, photos: 64 })).toBe(64);
});

test('on a fast disk, a batch is at most 1024 photos', () => {
  expect(nextBatchSize({ ms: 10, photos: 64 })).toBe(1024);
  expect(nextBatchSize({ ms: 0, photos: 64 })).toBe(1024);
});
