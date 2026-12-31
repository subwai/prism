import sharp from 'sharp';
import { expect } from 'vitest';

/** The most a color may differ, of 255, which allows for what lossy encoding changes. */
const TOLERANCE = 6;

/**
 * Checks the red, green and blue, from 0 to 255, of a pixel of an encoded photo. The pixel is given
 * as fractions of the photo's width and height, from its top left.
 */
export async function expectColor(
  encoded: Buffer,
  [across, down]: [across: number, down: number],
  expected: readonly number[],
) {
  // Without its profile, or Sharp would convert the colors to sRGB.
  const { data, info } = await sharp(encoded, { ignoreIcc: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const row = Math.floor(down * info.height);
  const start = (row * info.width + Math.floor(across * info.width)) * info.channels;
  const color = [...data.subarray(start, start + expected.length)];
  const difference = Math.max(
    ...color.map((value, index) => Math.abs(value - (expected[index] ?? 0))),
  );
  expect(difference, `${color.join(', ')} instead of ${expected.join(', ')}`).toBeLessThanOrEqual(
    TOLERANCE,
  );
}
