import { type Color, readMiddleRow } from './expect-color';
import {
  renderPhoto,
  type RenderPhotoOptions,
  type ToneAdjustment,
  type WhiteBalanceAdjustment,
} from '@prism/photo-engine';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';

type Adjustments = Pick<RenderPhotoOptions, 'tone' | 'whiteBalance'>;

const PATCH_WIDTH = 16;
const PHOTO_HEIGHT = 16;
const GREY: Color = [118, 118, 118];

/** A PNG whose every row holds `colors`, one a pixel. */
function photoOf(colors: Color[]): Promise<Buffer> {
  const row = Buffer.from(colors.flat());
  const pixels = Buffer.concat(Array.from({ length: PHOTO_HEIGHT }, () => row));
  const raw = { channels: 3, height: PHOTO_HEIGHT, width: colors.length } as const;
  return sharp(pixels, { raw }).png().toBuffer();
}

/** Renders a photo whose every row holds `colors`, and gives the row it became. */
async function renderRow(colors: Color[], adjustments: Adjustments): Promise<Color[]> {
  const { data } = await renderPhoto(await photoOf(colors), {
    ...adjustments,
    quality: 100,
    type: 'image/jpeg',
  });
  return readMiddleRow(data);
}

/** Renders a photo of wide patches side by side, and gives the color at the middle of each. */
async function renderPatches(patches: Color[], adjustments: Adjustments): Promise<Color[]> {
  const colors = patches.flatMap((color) => Array.from({ length: PATCH_WIDTH }, () => color));
  const row = await renderRow(colors, adjustments);
  return [...patches.keys()].map(
    (patch) => row[patch * PATCH_WIDTH + PATCH_WIDTH / 2] ?? [0, 0, 0],
  );
}

/** Renders patches of grey, and gives how bright each became, from 0 to 255. */
async function renderGreys(levels: number[], tone: ToneAdjustment): Promise<number[]> {
  const patches = levels.map((level): Color => [level, level, level]);
  return (await renderPatches(patches, { tone })).map(([, green]) => green);
}

/** The light a stored value stands for, by the curve sRGB and Display P3 share. */
function toLight(stored: number): number {
  const value = stored / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** How many stops brighter one stored value is than another. */
function stopsBetween(from: number, to: number): number {
  return Math.log2(toLight(to) / toLight(from));
}

test('changes nothing with every setting at its default', async () => {
  const photo = await photoOf([[0, 0, 0], [200, 40, 90], GREY, [255, 255, 255]]);
  const output = { quality: 100, type: 'image/jpeg' } as const;
  const plain = await renderPhoto(photo, output);
  const neutral = await renderPhoto(photo, {
    ...output,
    tone: { blacks: 0, contrast: 0, exposure: 0, highlights: 0, shadows: 0, whites: 0 },
    whiteBalance: { kind: 'as-shot' },
  });
  expect(neutral.data.equals(plain.data)).toBe(true);
});

describe('white balance', () => {
  test.for<{ whiteBalance: WhiteBalanceAdjustment; strongest: 'red' | 'blue' }>([
    { strongest: 'red', whiteBalance: { kind: 'relative', temperature: 40, tint: 0 } },
    { strongest: 'blue', whiteBalance: { kind: 'relative', temperature: -40, tint: 0 } },
    { strongest: 'red', whiteBalance: { kind: 'absolute', temperature: 9000, tint: 0 } },
    { strongest: 'blue', whiteBalance: { kind: 'absolute', temperature: 4500, tint: 0 } },
  ])('$whiteBalance makes grey more $strongest', async ({ strongest, whiteBalance }) => {
    const [[red, green, blue] = GREY] = await renderPatches([GREY], { whiteBalance });
    const warmth = strongest === 'red' ? [blue, green, red] : [red, green, blue];
    expect(warmth).toEqual(warmth.toSorted((one, other) => one - other));
    expect(Math.abs(red - blue)).toBeGreaterThan(15);
    // The photo doesn't get brighter or darker.
    expect(Math.abs(green - GREY[1])).toBeLessThan(6);
  });

  test.for(['absolute', 'relative'] as const)(
    '%s tint goes from green to magenta',
    async (kind) => {
      const temperature = kind === 'absolute' ? 6504 : 0;
      const greenness = async (tint: number) => {
        const whiteBalance = { kind, temperature, tint };
        const [[red, green, blue] = GREY] = await renderPatches([GREY], { whiteBalance });
        return green - (red + blue) / 2;
      };
      await expect(greenness(60)).resolves.toBeLessThan(-8);
      await expect(greenness(-60)).resolves.toBeGreaterThan(8);
    },
  );
});

describe('exposure', () => {
  test.for([1, -1])('%i stop doubles or halves the light', async (exposure) => {
    const levels = [60, 118];
    const rendered = await renderGreys(levels, { exposure });
    for (const [index, level] of levels.entries()) {
      expect(stopsBetween(level, rendered[index] ?? 0)).toBeCloseTo(exposure, 1);
    }
  });

  test('keeps highlights apart, and the hue of a bright color, as they near white', async () => {
    const greys = await renderGreys([180, 210, 235, 255], { exposure: 2 });
    expect(greys).toEqual([...new Set(greys)].toSorted((one, other) => one - other));
    expect(greys.at(-1)).toBeGreaterThanOrEqual(254);

    // Cut off at white, red and green would both be 255, which is yellow.
    const [[red, green, blue] = GREY] = await renderPatches([[250, 190, 120]], {
      tone: { exposure: 2 },
    });
    expect(red - green).toBeGreaterThan(8);
    expect(green - blue).toBeGreaterThan(8);
  });
});

describe('highlights and shadows', () => {
  test('change their own end of the tones', async () => {
    const levels = [0, 30, 225, 255];
    const [black = 0, dark = 0, bright = 0, white = 0] = await renderGreys(levels, {
      highlights: -100,
      shadows: 100,
    });
    expect(black).toBeLessThanOrEqual(1);
    expect(dark).toBeGreaterThan(45);
    expect(bright).toBeLessThan(210);
    // A blown-out sky doesn't turn grey.
    expect(white).toBeGreaterThan(225);
  });

  test('leave no halo along an edge, and keep the detail inside an area', async () => {
    const tone = { highlights: -100, shadows: 100 };
    const side = 256;
    const dark = Array.from({ length: side }, (): Color => [30, 30, 30]);
    const bright = Array.from({ length: side }, (): Color => [225, 225, 225]);
    const edge = (await renderRow([...dark, ...bright], { tone })).map(([, green]) => green);
    // Both sides stay level right up to the edge, but for the pixels JPEG itself disturbs.
    for (const levels of [edge.slice(0, side - 8), edge.slice(side + 8)]) {
      expect(Math.max(...levels) - Math.min(...levels)).toBeLessThanOrEqual(3);
    }

    const [darker, lighter]: [Color, Color] = [
      [82, 82, 82],
      [90, 90, 90],
    ];
    // Stripes a quarter of a stop apart, in the tones where both sliders press areas together most.
    // A plain curve would leave a third of their difference.
    const stripes = Array.from({ length: side / 4 }, () => [
      darker,
      darker,
      lighter,
      lighter,
    ]).flat();
    const striped = await renderRow(stripes, { tone });
    const [low = 0, high = 0] = [striped[132]?.[1], striped[134]?.[1]];
    expect(stopsBetween(low, high) / stopsBetween(82, 90)).toBeGreaterThan(0.75);
  });
});

test.for<{ tone: ToneAdjustment; changes: number[] }>([
  { changes: [0, -1, 0, 1, 0], tone: { contrast: 60 } },
  { changes: [0, 1, 0, -1, 0], tone: { contrast: -60 } },
  { changes: [0, 0, 1, 1, 0], tone: { whites: 60 } },
  { changes: [0, 0, 0, -1, -1], tone: { whites: -60 } },
  { changes: [1, 1, 1, 0, 0], tone: { blacks: 60 } },
  { changes: [0, -1, -1, 0, 0], tone: { blacks: -60 } },
])('$tone moves the right tones', async ({ changes, tone }) => {
  const levels = [0, 50, 118, 225, 255];
  const rendered = await renderGreys(levels, tone);
  const moved = rendered.map((level, index) => level - (levels[index] ?? 0));
  // Up to 2 levels is not a visible change.
  expect(moved.map((change) => (Math.abs(change) <= 2 ? 0 : Math.sign(change)))).toEqual(changes);
});

test.for<ToneAdjustment>([
  { blacks: 100, highlights: -100, shadows: 100, whites: -100 },
  { blacks: -100, contrast: 100, highlights: 100, shadows: 100, whites: 100 },
  { contrast: -100, exposure: 5, highlights: -100, shadows: 100 },
  // Past the end of the sliders.
  { contrast: 1e9, exposure: -1e9, highlights: 1e9, shadows: -1e9 },
])('never makes a darker tone brighter than a lighter one with %o', async (tone) => {
  const ramp = [...Array.from({ length: 256 }).keys()].flatMap((level): Color[] => [
    [level, level, level],
    [level, level, level],
  ]);
  const levels = (await renderRow(ramp, { tone })).map(([, green]) => green);
  const falls = levels.map((level, column) => (levels[column - 1] ?? 0) - level);
  // JPEG moves a pixel by a level or two of its own.
  expect(Math.max(...falls)).toBeLessThanOrEqual(2);
});

test.for<{ adjustments: Adjustments; error: string }>([
  { adjustments: { tone: { exposure: Number.NaN } }, error: 'must be numbers' },
  { adjustments: { tone: { shadows: Number.POSITIVE_INFINITY } }, error: 'must be numbers' },
  {
    adjustments: { whiteBalance: { kind: 'absolute', temperature: Number.NaN, tint: 0 } },
    error: 'must be numbers',
  },
])('rejects $adjustments', async ({ adjustments, error }) => {
  await expect(renderPatches([GREY], adjustments)).rejects.toThrow(error);
});
