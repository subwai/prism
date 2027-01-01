import sharp from 'sharp';
import { expect } from 'vitest';

/** The most a color may differ, of 255, which allows for what lossy encoding changes. */
const TOLERANCE = 6;

/** A pixel's red, green and blue, from 0 to 255. */
export type Color = [red: number, green: number, blue: number];

/** Reads the colors along the middle row of an encoded photo, from left to right. */
export async function readMiddleRow(encoded: Buffer): Promise<Color[]> {
  const { data, info } = await decodePixels(encoded);
  const row = Math.floor(info.height / 2) * info.width;
  return [...Array.from({ length: info.width }).keys()].map((column) => {
    const start = (row + column) * info.channels;
    return [data[start] ?? 0, data[start + 1] ?? 0, data[start + 2] ?? 0];
  });
}

/** Reads the color of one pixel of an encoded photo. */
export async function readColor(encoded: Buffer, column: number, row: number): Promise<Color> {
  const { data, info } = await decodePixels(encoded);
  const start = (row * info.width + column) * info.channels;
  return [data[start] ?? 0, data[start + 1] ?? 0, data[start + 2] ?? 0];
}

/** An encoded photo's pixels, as its encoder stored them. */
export function decodePixels(encoded: Buffer) {
  // Without its profile, or Sharp would convert the colors to sRGB.
  return sharp(encoded, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
}

/**
 * Checks the red, green and blue, from 0 to 255, of a pixel of an encoded photo. The pixel is given
 * as fractions of the photo's width and height, from its top left.
 */
export async function expectColor(
  encoded: Buffer,
  [across, down]: [across: number, down: number],
  expected: readonly number[],
) {
  const { data, info } = await decodePixels(encoded);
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
