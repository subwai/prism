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

// The middles of the four parts of the tones, with the splits where they are by default. A slider also
// reaches over the parts beside its own.
const MIDDLES = [32, 96, 160, 224];

test.for<{ changes: number[]; parametric: CurvesAdjustment['parametric'] }>([
  { changes: [-1, -1, 0, 0], parametric: { shadows: -100 } },
  { changes: [1, 1, 1, 0], parametric: { darks: 100 } },
  { changes: [0, -1, -1, -1], parametric: { lights: -100 } },
  { changes: [0, 0, 1, 1], parametric: { highlights: 100 } },
  // The shadows now reach up to where the lights were.
  {
    changes: [1, 1, 1, 0],
    parametric: { highlightSplit: 90, midtoneSplit: 70, shadowSplit: 60, shadows: 100 },
  },
])('$parametric moves the right tones', async ({ changes, parametric }) => {
  await expect(movedGreys(MIDDLES, { curves: { parametric } })).resolves.toEqual(changes);
});

test('the sliders and the points together make the curve Lightroom makes', async () => {
  const curves: CurvesAdjustment = {
    parametric: { darks: -15, highlights: 15, lights: 20, shadows: -20 },
    rgb: [
      [0, 12],
      [64, 52],
      [192, 208],
      [255, 245],
    ],
  };
  const rendered = await renderGreys([24, 60, 96, 120, 156, 192, 228], { curves });
  // Measured on a JPEG that Lightroom exported with these settings.
  for (const [index, expected] of [18, 36, 78, 118, 180, 224, 242].entries()) {
    expect(Math.abs((rendered[index] ?? 0) - expected)).toBeLessThanOrEqual(5);
  }
});
