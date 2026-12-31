import { GREY, movedGreys, renderGreys, renderPatches } from './render-colors';
import type { CurvesAdjustment } from '@prism/photo-engine';
import { expect, test } from 'vitest';

test('a point curve goes through its points, and is level outside them', async () => {
  const curves: CurvesAdjustment = {
    rgb: [
      [20, 10],
      [64, 50],
      [192, 205],
      [230, 250],
    ],
  };
  const rendered = await renderGreys([0, 20, 64, 192, 230, 255], { curves });
  for (const [index, output] of [10, 10, 50, 205, 250, 250].entries()) {
    expect(Math.abs((rendered[index] ?? 0) - output)).toBeLessThanOrEqual(1);
  }
});

test('the curve for all channels keeps hues, and the curve for one changes them', async () => {
  const lift: CurvesAdjustment['rgb'] = [
    [0, 0],
    [128, 160],
    [255, 255],
  ];
  const [red, green, blue] = await renderPatches([GREY, GREY, GREY], { curves: { rgb: lift } });
  expect([red, green, blue]).toEqual([red, red, red]);

  for (const [channel, name] of (['red', 'green', 'blue'] as const).entries()) {
    const [tinted = GREY] = await renderPatches([GREY], { curves: { [name]: lift } });
    const others = tinted.toSpliced(channel, 1);
    expect((tinted[channel] ?? 0) - Math.max(...others)).toBeGreaterThan(15);
  }
});

// The middles of the four parts of the tones, with the splits where they are by default.
const MIDDLES = [32, 96, 160, 224];

test.for<{ changes: number[]; parametric: CurvesAdjustment['parametric'] }>([
  { changes: [-1, 0, 0, 0], parametric: { shadows: -100 } },
  { changes: [0, 1, 0, 0], parametric: { darks: 100 } },
  { changes: [0, 0, -1, 0], parametric: { lights: -100 } },
  { changes: [0, 0, 0, 1], parametric: { highlights: 100 } },
  // The shadows now reach up to where the lights were.
  {
    changes: [1, 1, 0, 0],
    parametric: { highlightSplit: 90, midtoneSplit: 70, shadowSplit: 60, shadows: 100 },
  },
])('$parametric moves the right tones', async ({ changes, parametric }) => {
  await expect(movedGreys(MIDDLES, { curves: { parametric } })).resolves.toEqual(changes);
});
