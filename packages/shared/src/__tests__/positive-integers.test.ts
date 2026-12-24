import { parsePositiveInteger } from '#positive-integers';
import { expect, test } from 'vitest';

test('reads whole numbers from 1 up', () => {
  expect(['1', '42', '9007199254740991'].map((text) => parsePositiveInteger(text))).toEqual([
    1, 42, 9_007_199_254_740_991,
  ]);
});

test('turns down anything else, such as a number too large to hold exactly', () => {
  for (const text of ['', '0', '-1', '007', '1.5', '1e3', ' 1', 'one', '9007199254740992']) {
    expect(parsePositiveInteger(text)).toBeNull();
  }
});
