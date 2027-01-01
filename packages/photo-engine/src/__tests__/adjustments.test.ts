import type { Color } from './expect-color';
import {
  type Adjustments,
  GREY,
  movedGreys,
  photoOf,
  renderGreys,
  renderPatches,
  renderRow,
} from './render-colors';
import {
  type CurvePoint,
  renderPhoto,
  type RenderPhotoOptions,
  type ToneAdjustment,
  type WhiteBalanceAdjustment,
} from '@prism/photo-engine';
import { describe, expect, test } from 'vitest';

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
  const straight: CurvePoint[] = [
    [0, 0],
    [90, 90],
    [255, 255],
  ];
  const neutral = await renderPhoto(photo, {
    ...output,
    color: {
      colorGrading: { balance: 40, blending: 100, shadowHue: 200, shadowSat: 0 },
      convertToGrayscale: false,
      grayMixer: { red: 50 },
      hsl: { blue: { hue: 0, luminance: 0, saturation: 0 } },
      saturation: 0,
      vibrance: 0,
    },
    curves: { blue: straight, parametric: { lights: 0, shadowSplit: 10 }, rgb: straight },
    tone: { blacks: 0, contrast: 0, exposure: 0, highlights: 0, shadows: 0, whites: 0 },
    vignette: { amount: 0, feather: 10, midpoint: 0 },
    whiteBalance: { kind: 'as-shot' },
  });
  expect(neutral.data.equals(plain.data)).toBe(true);
});

describe('white balance', () => {
  test.for<{ whiteBalance: WhiteBalanceAdjustment; strongest: 'red' | 'blue' }>([
    { strongest: 'red', whiteBalance: { kind: 'relative', temperature: 40, tint: 0 } },
    { strongest: 'blue', whiteBalance: { kind: 'relative', temperature: -40, tint: 0 } },
    { strongest: 'red', whiteBalance: { kind: 'absolute', temperature: 9000, tint: 0 } },
    { strongest: 'blue', whiteBalance: { kind: 'absolute', temperature: 3500, tint: 0 } },
  ])('$whiteBalance makes grey more $strongest', async ({ strongest, whiteBalance }) => {
    const [[red, green, blue] = GREY] = await renderPatches([GREY], { whiteBalance });
    const warmth = strongest === 'red' ? [blue, green, red] : [red, green, blue];
    expect(warmth).toEqual(warmth.toSorted((one, other) => one - other));
    expect(Math.abs(red - blue)).toBeGreaterThan(15);
  });

  test('keeps white white, and turns no other tone into it', async () => {
    const white: Color = [255, 255, 255];
    const nearWhite: Color = [235, 235, 235];
    for (const temperature of [-60, 60]) {
      const whiteBalance = { kind: 'relative', temperature, tint: 0 } as const;
      const [brightest, next = white] = await renderPatches([white, nearWhite], { whiteBalance });
      expect(brightest).toEqual(white);
      expect(Math.min(...next)).toBeLessThan(250);
    }
  });

  test.for(['absolute', 'relative'] as const)(
    '%s tint goes from green to magenta',
    async (kind) => {
      const temperature = kind === 'absolute' ? 5003 : 0;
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
  test('changes the light of the scene, so middle tones move more than bright ones', async () => {
    const levels = [60, 118, 200, 220];
    const darker = await renderGreys(levels, { tone: { exposure: -1 } });
    // What Lightroom made of the same greys in a JPEG it exported with this exposure.
    for (const [index, expected] of [35, 76, 150, 177].entries()) {
      expect(Math.abs((darker[index] ?? 0) - expected)).toBeLessThanOrEqual(5);
    }
    const back = await renderGreys(darker, { tone: { exposure: 1 } });
    for (const [index, level] of levels.slice(0, 3).entries()) {
      expect(Math.abs((back[index] ?? 0) - level)).toBeLessThanOrEqual(3);
    }
  });

  test('keeps highlights apart, and the hue of a bright color, as they near white', async () => {
    const greys = await renderGreys([180, 210, 235, 255], { tone: { exposure: 2 } });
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
      tone: { highlights: -100, shadows: 100 },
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
  await expect(movedGreys([0, 50, 118, 225, 255], { tone })).resolves.toEqual(changes);
});

test.for<Adjustments>([
  { tone: { blacks: 100, highlights: -100, shadows: 100, whites: -100 } },
  { tone: { blacks: -100, contrast: 100, highlights: 100, shadows: 100, whites: 100 } },
  { tone: { contrast: -100, exposure: 5, highlights: -100, shadows: 100 } },
  // Past the end of the sliders.
  { tone: { contrast: 1e9, exposure: -1e9, highlights: 1e9, shadows: -1e9 } },
  { curves: { parametric: { darks: -100, highlights: -100, lights: 100, shadows: 100 } } },
  // An ordinary spline would swing below the first of these points and above the last.
  {
    curves: {
      rgb: [
        [0, 40],
        [120, 45],
        [130, 200],
        [255, 205],
      ],
    },
  },
  { color: { colorGrading: { blending: 0, highlightLum: -100, shadowLum: 100 } } },
])('never makes a darker tone brighter than a lighter one with %o', async (adjustments) => {
  const ramp = [...Array.from({ length: 256 }).keys()].flatMap((level): Color[] => [
    [level, level, level],
    [level, level, level],
  ]);
  const levels = (await renderRow(ramp, adjustments)).map(([, green]) => green);
  const falls = levels.map((level, column) => (levels[column - 1] ?? 0) - level);
  // JPEG moves a pixel by a level or two of its own.
  expect(Math.max(...falls)).toBeLessThanOrEqual(2);
});

const { NaN: notANumber } = Number;

test.for<{ error: string; options: Partial<RenderPhotoOptions> }>([
  { error: 'must be numbers', options: { tone: { exposure: notANumber } } },
  { error: 'must be numbers', options: { tone: { shadows: Number.POSITIVE_INFINITY } } },
  {
    error: 'must be numbers',
    options: { whiteBalance: { kind: 'absolute', temperature: notANumber, tint: 0 } },
  },
  { error: 'must be numbers', options: { curves: { parametric: { darks: notANumber } } } },
  { error: 'must be numbers', options: { curves: { red: [[0, notANumber]] } } },
  { error: 'must have points', options: { curves: { rgb: [] } } },
  { error: 'must be numbers', options: { color: { hsl: { aqua: { hue: notANumber } } } } },
  { error: 'must be numbers', options: { color: { colorGrading: { balance: notANumber } } } },
  { error: 'must be numbers', options: { vignette: { feather: notANumber } } },
])('rejects $options', async ({ error, options }) => {
  const photo = await photoOf([GREY]);
  await expect(renderPhoto(photo, { ...options, type: 'image/jpeg' })).rejects.toThrow(error);
});
