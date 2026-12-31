import { ciede2000 } from '../metrics/ciede2000';
import { displayP3ToLab, type Lab } from '../metrics/lab';
import { type Pixels, scorePixels } from '../metrics/score-pixels';
import { expect, test } from 'vitest';

const EDGE = 16;

/** A small photo whose pixels each get a value from 0 to 255, the same for red, green and blue. */
function greyPhoto(valueAt: (column: number, row: number) => number): Pixels {
  const data = Uint8Array.from({ length: EDGE * EDGE * 3 }, (_none, index) => {
    const pixel = Math.floor(index / 3);
    return valueAt(pixel % EDGE, Math.floor(pixel / EDGE));
  });
  return { data, height: EDGE, width: EDGE };
}

/** Uneven stripes, so that moving or inverting them changes every window. */
function stripes(column: number): number {
  return column % 5 < 2 ? 200 : 60;
}

// Pairs of colors and their ΔE from table 1 of the paper that `ciede2000` names. They cover blues,
// hues on either side of 0 degrees, a grey, and colors that barely differ.
test.each<[one: Lab, other: Lab, difference: number]>([
  [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
  [[50, 0, 0], [50, -1, 2], 2.3669],
  [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
  [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
  [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
  [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
  [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
])('gives the published ΔE of %j and %j, either way around', (one, other, difference) => {
  expect(ciede2000(one, other)).toBeCloseTo(difference, 4);
  expect(ciede2000(other, one)).toBeCloseTo(difference, 4);
  expect(ciede2000(one, one)).toBe(0);
});

test('converts Display P3 to Lab', () => {
  const colors = [
    displayP3ToLab(255, 255, 255),
    displayP3ToLab(0, 0, 0),
    displayP3ToLab(255, 0, 0),
  ];
  const expected = [
    [100, 0, 0],
    [0, 0, 0],
    // More vivid than sRGB's red, whose Lab is 53.2, 80.1, 67.2.
    [54.97, 94.09, 94.77],
  ];
  for (const [index, color] of colors.entries()) {
    for (const [part, value] of color.entries()) {
      expect(value).toBeCloseTo(expected[index]?.[part] ?? Number.NaN, 1);
    }
  }
});

test('finds no difference between a photo and itself', () => {
  const photo = greyPhoto(stripes);
  const { channels, colorDifference, similarity } = scorePixels(photo, photo);
  expect(similarity).toBeCloseTo(1, 10);
  expect(colorDifference).toMatchObject({ median: 0, percentile95: 0 });
  expect(channels.red).toEqual({ histogram: 0, mean: 0 });
});

test('scores lost detail by SSIM, and a brighter photo by its channels', () => {
  const photo = greyPhoto(stripes);
  const inverted = greyPhoto((column) => 255 - stripes(column));
  const shifted = greyPhoto((column) => stripes(column + 1));
  const brighter = greyPhoto((column) => stripes(column) + 10);

  expect(scorePixels(photo, inverted).similarity).toBeLessThan(0);
  expect(scorePixels(photo, shifted).similarity).toBeLessThan(0.9);
  const { channels, similarity } = scorePixels(photo, brighter);
  expect(similarity).toBeGreaterThan(0.9);
  expect(channels.green).toEqual({ histogram: 1, mean: 10 });
});
