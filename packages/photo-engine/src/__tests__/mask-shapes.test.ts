import type { Color } from './expect-color';
import {
  ADDED,
  brightnessAt,
  GREY_LEVEL,
  HALF_A_STOP_UP,
  maskGroup,
  ONE_STOP_UP,
  renderMasks,
  selectedAt,
} from './render-masks';
import type { BrushDab, MaskShape } from '@prism/photo-engine';
import { describe, expect, test } from 'vitest';

/** How bright a grey photo is at some places once `dabs` are painted on it. */
function paint(dabs: BrushDab[], places: [across: number, down: number][]) {
  return brightnessAt([maskGroup([{ ...ADDED, dabs, kind: 'brush' }])], places);
}

test('a linear gradient fades evenly in stops between its two points', async () => {
  const [start = 0, quarter = 0, middle = 0, end = 0] = await brightnessAt(
    [maskGroup([{ ...ADDED, fullX: 1, fullY: 0.5, kind: 'linear', zeroX: 0, zeroY: 0.5 }])],
    [
      [0.01, 0.5],
      [0.25, 0.1],
      [0.5, 0.9],
      [0.99, 0.5],
    ],
  );
  expect(start).toBeLessThanOrEqual(GREY_LEVEL + 2);
  expect(quarter).toBeGreaterThan(start);
  // Half a stop up.
  expect(Math.abs(middle - HALF_A_STOP_UP)).toBeLessThanOrEqual(3);
  expect(end).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
});

test('a slanted gradient runs square to the line between its points', async () => {
  // 45 degrees in pixels, though not in fractions of this wide photo.
  const slanted = {
    ...ADDED,
    fullX: 0.75,
    fullY: 1,
    kind: 'linear',
    zeroX: 0.25,
    zeroY: 0,
  } as const;
  const [below = 0, right = 0] = await brightnessAt(
    [maskGroup([slanted])],
    [
      [0.375, 0.75],
      [0.625, 0.25],
    ],
  );
  expect(Math.abs(below - right)).toBeLessThanOrEqual(2);
});

test('a radial gradient selects an ellipse, softer with more feather', async () => {
  const ellipse = {
    ...ADDED,
    bottom: 0.9,
    kind: 'radial',
    left: 0.1,
    right: 0.9,
    top: 0.1,
  } as const;
  const places: [number, number][] = [
    [0.5, 0.5],
    [0.8, 0.5],
    [0.5, 0.8],
    [0.15, 0.15],
  ];
  const hard = { ...ellipse, angle: 0, feather: 0, midpoint: 50 };
  await expect(selectedAt([maskGroup([hard])], places)).resolves.toEqual([1, 1, 1, 0]);
  const soft = { ...ellipse, angle: 0, feather: 100, midpoint: 50 };
  await expect(selectedAt([maskGroup([soft])], places)).resolves.toEqual([1, 0.5, 0.5, 0]);
});

test('a turned radial gradient is given by two corners of its box, even with the bottom on top', async () => {
  // 80 pixels wide and 16 tall, turned 20 degrees counterclockwise around the photo's center.
  const turned = {
    ...ADDED,
    angle: -20,
    bottom: 0.372,
    feather: 0,
    kind: 'radial',
    left: 0.08,
    midpoint: 50,
    right: 0.92,
    top: 0.628,
  } as const;
  expect(turned.bottom).toBeLessThan(turned.top);
  const places: [number, number][] = [
    [0.5, 0.5],
    // Along its length, which rises to the right.
    [0.8, 0.29],
    [0.2, 0.71],
    // The same distance the other way.
    [0.8, 0.71],
    [0.2, 0.29],
    // Just outside its flat side.
    [0.5, 0.75],
  ];
  await expect(selectedAt([maskGroup([turned])], places)).resolves.toEqual([1, 1, 1, 0, 0, 0]);
});

describe('a brush', () => {
  const dab: BrushDab = { centerX: 0.5, centerY: 0.5, feather: 0, radius: 0.2 };

  test('paints round dabs, whose radius is a part of the photo’s width', async () => {
    const [center = 0, right = 0, below = 0, outside = 0] = await paint(
      [dab],
      [
        [0.5, 0.5],
        [0.65, 0.5],
        [0.5, 0.8],
        [0.72, 0.5],
      ],
    );
    expect(Math.min(center, right, below)).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
    expect(outside).toBeLessThanOrEqual(GREY_LEVEL + 2);
  });

  test('softens with feather, and builds up with flow to its density', async () => {
    const halfway: [number, number][] = [
      [0.5, 0.5],
      [0.6, 0.5],
    ];
    const [middle = 0, side = 0] = await paint([{ ...dab, feather: 100 }], halfway);
    expect(middle).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
    expect(side).toBeLessThan(middle - 20);

    const center: [number, number][] = [[0.5, 0.5]];
    const light = { ...dab, density: 50, flow: 50 };
    const [once = 0] = await paint([light], center);
    const [often = 0] = await paint(
      Array.from({ length: 40 }, () => light),
      center,
    );
    expect(once).toBeGreaterThan(GREY_LEVEL);
    expect(once).toBeLessThan(often - 10);
    // Half a stop up.
    expect(Math.abs(often - HALF_A_STOP_UP)).toBeLessThanOrEqual(3);
  });

  test('erases with a density of 0, but only what was painted before', async () => {
    const eraser = { ...dab, centerX: 0.6, density: 0 };
    const places: [number, number][] = [
      [0.35, 0.5],
      [0.6, 0.5],
    ];
    const [kept = 0, erased = 0] = await paint([dab, eraser], places);
    expect(kept).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
    expect(erased).toBeLessThanOrEqual(GREY_LEVEL + 2);
    const [, painted = 0] = await paint([eraser, dab], places);
    expect(painted).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
  });
});

test('a luminance range selects by brightness, and fades out beside it', async () => {
  const levels = [20, 95, 118, 145, 230];
  const range = { falloffHigh: 0.2, falloffLow: 0.2, kind: 'luminance-range' } as const;
  const row = levels.flatMap((level) =>
    Array.from({ length: 16 }, (): Color => [level, level, level]),
  );
  const colorAt = await renderMasks(row, [
    maskGroup([{ ...ADDED, ...range, max: 0.62, min: 0.57 }]),
  ]);
  const rises = await Promise.all(
    levels.map(async (level, index) => (await colorAt(index * 16 + 8, 24))[1] - level),
  );
  const [dark = 0, darker = 0, middle = 0, brighter = 0, bright = 0] = rises;
  expect(Math.max(Math.abs(dark), Math.abs(bright))).toBeLessThanOrEqual(1);
  expect(middle).toBeGreaterThanOrEqual(ONE_STOP_UP - GREY_LEVEL - 2);
  for (const nearby of [darker, brighter]) {
    expect(nearby).toBeGreaterThan(5);
    expect(nearby).toBeLessThan(middle - 5);
  }
});

test('a color range selects colors near its samples', async () => {
  const [red, green]: Color[] = [
    [200, 60, 50],
    [70, 150, 60],
  ];
  const row = [red, green].flatMap((color) => Array.from({ length: 16 }, () => color as Color));
  const before = await renderMasks(row, []);
  // Of these two colors, the red one is the darkest, the reddest and the yellowest.
  const sample: [number, number, number] = [0, 1, 1];
  const range: MaskShape = { ...ADDED, amount: 0.5, kind: 'color-range', samples: [sample] };
  const after = await renderMasks(row, [maskGroup([range])]);
  expect((await after(8, 24))[0]).toBeGreaterThan((await before(8, 24))[0] + 20);
  await expect(after(24, 24)).resolves.toEqual(await before(24, 24));
});
