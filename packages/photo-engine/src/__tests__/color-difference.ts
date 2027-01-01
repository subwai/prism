import { decodePixels } from './expect-color';

// How different two images look, as the distance between their colors in CIE Lab (CIE76). A difference
// of 1 is about the smallest that people can see.

/** From the light of Display P3 to the CIE's XYZ, as parts of its white. */
const TO_XYZ = [
  [0.4865709 / 0.9504559, 0.2656677 / 0.9504559, 0.1982173 / 0.9504559],
  [0.2289746, 0.6917385, 0.0792869],
  [0, 0.0451134 / 1.0890578, 1.0439444 / 1.0890578],
] as const;

/** The light each stored value stands for. */
const LIGHT = [...Array.from({ length: 256 }).keys()].map((stored) => {
  const value = stored / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/** A pixel's lightness, and how red and how yellow it is. */
function toLab(pixels: Buffer, start: number): [number, number, number] {
  const [redness, brightness, blueness] = TO_XYZ.map((weights) => {
    const light = weights.reduce(
      (sum, weight, channel) => sum + weight * (LIGHT[pixels[start + channel] ?? 0] ?? 0),
      0,
    );
    return light > 216 / 24_389 ? Math.cbrt(light) : ((24_389 / 27) * light + 16) / 116;
  }) as [number, number, number];
  return [116 * brightness - 16, 500 * (redness - brightness), 200 * (brightness - blueness)];
}

/** Compares two encoded Display P3 images of the same size, pixel by pixel. */
export async function measureColorDifference(one: Buffer, other: Buffer) {
  const [{ data: pixels }, { data: otherPixels }] = await Promise.all([
    decodePixels(one),
    decodePixels(other),
  ]);
  const differences = new Float32Array(pixels.length / 3);
  for (let pixel = 0; pixel < differences.length; pixel += 1) {
    const color = toLab(pixels, pixel * 3);
    const otherColor = toLab(otherPixels, pixel * 3);
    differences[pixel] = Math.hypot(
      ...color.map((value, index) => value - (otherColor[index] ?? 0)),
    );
  }
  differences.sort();
  return {
    median: differences[Math.floor(differences.length / 2)] ?? 0,
    /** All but the worst 5% of the pixels differ by less. */
    percentile95: differences[Math.floor(differences.length * 0.95)] ?? 0,
  };
}
