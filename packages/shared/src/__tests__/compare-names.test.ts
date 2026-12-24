import { compareNames } from '#compare-names';
import { expect, test } from 'vitest';

test('orders names with their numbers by value and their letters in any case', () => {
  expect(['photo 10', 'Photo 2', 'album', 'Beach'].toSorted(compareNames)).toEqual([
    'album',
    'Beach',
    'Photo 2',
    'photo 10',
  ]);
});
