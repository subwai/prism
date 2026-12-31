import { type ChannelDifference, compareChannel } from '#metrics/channels';
import { ciede2000 } from '#metrics/ciede2000';
import { displayP3ToLab } from '#metrics/lab';
import { structuralSimilarity } from '#metrics/ssim';

/** A decoded Display P3 image. */
export interface Pixels {
  /** Each pixel's red, green and blue, from 0 to 255, row by row. */
  data: Uint8Array;
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** How close Prism's image comes to Lightroom's. */
export interface PixelScores {
  /** How different the colors look, as CIEDE2000 ΔE. */
  colorDifference: {
    /** The ΔE half of the pixels stay under. */
    median: number;
    /** The ΔE 95% of the pixels stay under. */
    percentile95: number;
    /** Each pixel's own ΔE, row by row. */
    perPixel: Float32Array;
  };
  /** How alike the detail is, as SSIM: 1 is the same. */
  similarity: number;
  /** How Prism's red, green and blue differ from Lightroom's. */
  channels: Record<'red' | 'green' | 'blue', ChannelDifference>;
}

/** The value that `part`, from 0 to 1, of `sorted` lies under. */
function percentile(sorted: Float32Array, part: number): number {
  return sorted[Math.round(part * (sorted.length - 1))] ?? 0;
}

/** Scores Prism's `rendered` image against Lightroom's `reference` of the same size. */
export function scorePixels(reference: Pixels, rendered: Pixels): PixelScores {
  const { height, width } = reference;
  const pixelCount = width * height;
  const perPixel = new Float32Array(pixelCount);
  const referenceLightness = new Float32Array(pixelCount);
  const renderedLightness = new Float32Array(pixelCount);
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const expected = labAt(reference.data, pixel);
    const actual = labAt(rendered.data, pixel);
    perPixel[pixel] = ciede2000(expected, actual);
    const [expectedLightness] = expected;
    const [actualLightness] = actual;
    referenceLightness[pixel] = expectedLightness;
    renderedLightness[pixel] = actualLightness;
  }
  const sorted = perPixel.toSorted();
  return {
    channels: {
      blue: compareChannel(reference.data, rendered.data, 2),
      green: compareChannel(reference.data, rendered.data, 1),
      red: compareChannel(reference.data, rendered.data, 0),
    },
    colorDifference: {
      median: percentile(sorted, 0.5),
      perPixel,
      percentile95: percentile(sorted, 0.95),
    },
    similarity: structuralSimilarity(
      { height, values: referenceLightness, width },
      { height, values: renderedLightness, width },
    ),
  };
}

function labAt(data: Uint8Array, pixel: number) {
  const start = pixel * 3;
  return displayP3ToLab(data[start] ?? 0, data[start + 1] ?? 0, data[start + 2] ?? 0);
}
