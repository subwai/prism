import { stableFraction } from '#stable-fraction';
import { expect, test } from 'vitest';

test('the same text always gives the same fraction', () => {
  expect(stableFraction('IMG_0001.jpg')).toBe(stableFraction('IMG_0001.jpg'));
});

test('fractions run from 0 up to 1, spread across similar texts', () => {
  const fractions = Array.from({ length: 1000 }, (_name, index) =>
    stableFraction(`IMG_${String(index).padStart(4, '0')}.jpg`),
  );
  expect(fractions.every((fraction) => fraction >= 0 && fraction < 1)).toBe(true);
  // About a tenth fall in each tenth of the range.
  for (const tenth of Array.from({ length: 10 }, (_tenth, index) => index)) {
    const inTenth = fractions.filter((fraction) => Math.floor(fraction * 10) === tenth);
    expect(inTenth.length).toBeGreaterThan(60);
    expect(inTenth.length).toBeLessThan(140);
  }
});
