import type { Size } from '../display-p3-images';
import sharp from 'sharp';

/** The ΔE shown as the brightest color. Anything more different looks the same. */
export const HEATMAP_LIMIT = 20;

/** One hue from dark to light, evenly spaced from a ΔE of 0 to the limit. */
export const HEATMAP_COLORS = [
  [10, 12, 18],
  [13, 54, 107],
  [42, 120, 214],
  [134, 182, 239],
  [240, 247, 255],
] as const;

/** The color for a ΔE, mixed from the two nearest in the list. */
function colorOf(difference: number): number[] {
  const position =
    (Math.min(difference, HEATMAP_LIMIT) / HEATMAP_LIMIT) * (HEATMAP_COLORS.length - 1);
  const below = Math.min(Math.floor(position), HEATMAP_COLORS.length - 2);
  const [from, to] = HEATMAP_COLORS.slice(below, below + 2);
  return [0, 1, 2].map((channel) => {
    const start = from?.[channel] ?? 0;
    return start + ((to?.[channel] ?? 0) - start) * (position - below);
  });
}

/** Draws each pixel's ΔE as a PNG: dark where the images match, and light where they don't. */
export function drawHeatmap(differences: Float32Array, size: Size): Promise<Buffer> {
  const pixels = new Uint8ClampedArray(differences.length * 3);
  for (const [pixel, difference] of differences.entries()) {
    pixels.set(colorOf(difference), pixel * 3);
  }
  return sharp(pixels, { raw: { ...size, channels: 3 } })
    .png()
    .toBuffer();
}
