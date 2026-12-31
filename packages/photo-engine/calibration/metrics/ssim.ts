/** How bright each pixel of an image is, row by row. */
export interface LightnessImage {
  /** Lightness from 0 to 100, one a pixel. */
  values: Float32Array;
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** The images are compared a square of this many pixels at a time, each half over the last. */
const WINDOW = 8;
const STEP = WINDOW / 2;

/** The formula's usual constants, for values up to 100. They keep flat areas from dividing by 0. */
const MEAN_FLOOR = (0.01 * 100) ** 2;
const VARIANCE_FLOOR = (0.03 * 100) ** 2;

/** Where the windows start along an edge of `length` pixels. A short edge has one window. */
function windowStarts(length: number): number[] {
  const count = Math.max(1, Math.floor((length - WINDOW) / STEP) + 1);
  return Array.from({ length: count }, (_none, index) => index * STEP);
}

/** The likeness of the two images in the window whose top left corner is given. */
function windowSimilarity(
  one: LightnessImage,
  other: LightnessImage,
  left: number,
  top: number,
): number {
  let count = 0;
  let sum1 = 0;
  let sum2 = 0;
  let squares1 = 0;
  let squares2 = 0;
  let products = 0;
  for (let row = top; row < Math.min(top + WINDOW, one.height); row += 1) {
    for (let column = left; column < Math.min(left + WINDOW, one.width); column += 1) {
      const value1 = one.values[row * one.width + column] ?? 0;
      const value2 = other.values[row * one.width + column] ?? 0;
      count += 1;
      sum1 += value1;
      sum2 += value2;
      squares1 += value1 * value1;
      squares2 += value2 * value2;
      products += value1 * value2;
    }
  }
  const mean1 = sum1 / count;
  const mean2 = sum2 / count;
  const variance1 = squares1 / count - mean1 * mean1;
  const variance2 = squares2 / count - mean2 * mean2;
  const covariance = products / count - mean1 * mean2;
  return (
    ((2 * mean1 * mean2 + MEAN_FLOOR) * (2 * covariance + VARIANCE_FLOOR)) /
    ((mean1 ** 2 + mean2 ** 2 + MEAN_FLOOR) * (variance1 + variance2 + VARIANCE_FLOOR))
  );
}

/**
 * SSIM, how alike the detail of two images of the same size is: 1 for the same image, about 0 for
 * unrelated ones, and below 0 where one is the other's negative. It averages the brightness,
 * contrast and pattern of small windows, so it sees halos and lost detail that ΔE misses.
 */
export function structuralSimilarity(one: LightnessImage, other: LightnessImage): number {
  let total = 0;
  const rows = windowStarts(one.height);
  const columns = windowStarts(one.width);
  for (const top of rows) {
    for (const left of columns) {
      total += windowSimilarity(one, other, left, top);
    }
  }
  return total / (rows.length * columns.length);
}
