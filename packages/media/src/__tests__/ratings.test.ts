import { ratingFrom } from '#ratings';
import { expect, test } from 'vitest';

test('ratings are whole numbers of stars from one to five', () => {
  expect(ratingFrom(3)).toBe(3);
  expect(ratingFrom('5')).toBe(5);
  // XMP's 0 is no rating, -1 rejected; Windows' percentages are not stars either.
  expect([0, -1, 75, 2.5, null].map((value) => ratingFrom(value))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
