/** How one color channel differs between two images. */
export interface ChannelDifference {
  /** How much brighter the second image is on average, from -255 to 255. */
  mean: number;
  /**
   * The part of the pixels whose value would have to change for both images to hold the same values
   * equally often, from 0 to 1. This is half the L1 distance between their histograms.
   */
  histogram: number;
}

/** Counts how often each value from 0 to 255 is in one of the three channels of `pixels`. */
function countValues(pixels: Uint8Array, channel: number): Uint32Array {
  const counts = new Uint32Array(256);
  for (let index = channel; index < pixels.length; index += 3) {
    const value = pixels[index] ?? 0;
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

/** Compares one channel, 0 to 2 for red to blue, of two images with as many pixels. */
export function compareChannel(
  reference: Uint8Array,
  rendered: Uint8Array,
  channel: number,
): ChannelDifference {
  const pixelCount = reference.length / 3;
  const before = countValues(reference, channel);
  const after = countValues(rendered, channel);
  let sum = 0;
  let distance = 0;
  for (const [value, count] of after.entries()) {
    const difference = count - (before[value] ?? 0);
    sum += value * difference;
    distance += Math.abs(difference);
  }
  return { histogram: distance / 2 / pixelCount, mean: sum / pixelCount };
}
