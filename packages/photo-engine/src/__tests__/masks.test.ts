import type { Color } from './expect-color';
import { GREY } from './render-colors';
import {
  ADDED,
  brightnessAt,
  EVERYWHERE,
  GREY_LEVEL,
  HALF_A_STOP_UP,
  LEFT_HALF,
  maskGroup,
  ONE_STOP_UP,
  renderMasks,
  selectedAt,
  TOP_HALF,
  WIDTH,
} from './render-masks';
import type { LocalAdjustments, MaskGroup } from '@prism/photo-engine';
import { describe, expect, test } from 'vitest';

/** What `adjustments` make of patches of color, side by side. */
async function adjust(patches: Color[], adjustments: LocalAdjustments, amount = 1) {
  const patchWidth = 16;
  const row = patches.flatMap((color) => Array.from({ length: patchWidth }, () => color));
  const colorAt = await renderMasks(row, [maskGroup([EVERYWHERE], { adjustments, amount })]);
  return Promise.all([...patches.keys()].map((index) => colorAt((index + 0.5) * patchWidth, 24)));
}

describe('groups', () => {
  /** The middles of the photo's quarters: top left, top right, bottom left, bottom right. */
  const quarters: [number, number][] = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];

  test.for<{ name: string; mask: MaskGroup; selected: number[] }>([
    { mask: maskGroup([LEFT_HALF, TOP_HALF]), name: 'add', selected: [1, 1, 1, 0] },
    {
      mask: maskGroup([LEFT_HALF, { ...TOP_HALF, op: 'subtract' }]),
      name: 'subtract',
      selected: [0, 0, 1, 0],
    },
    {
      mask: maskGroup([LEFT_HALF, { ...TOP_HALF, op: 'intersect' }]),
      name: 'intersect',
      selected: [1, 0, 0, 0],
    },
    {
      mask: maskGroup([LEFT_HALF, { ...TOP_HALF, inverted: true, op: 'intersect' }]),
      name: 'intersect with the outside of a shape',
      selected: [0, 0, 1, 0],
    },
    {
      mask: maskGroup([LEFT_HALF, TOP_HALF], { inverted: true }),
      name: 'invert the whole group',
      selected: [0, 0, 0, 1],
    },
    {
      mask: maskGroup([LEFT_HALF], { enabled: false }),
      name: 'switch a group off',
      selected: [0, 0, 0, 0],
    },
    {
      mask: maskGroup([LEFT_HALF], { amount: 0 }),
      name: 'an amount of 0',
      selected: [0, 0, 0, 0],
    },
  ])('$name', async ({ mask, selected }) => {
    await expect(selectedAt([mask], quarters)).resolves.toEqual(selected);
  });

  test('an amount of 2 doubles the sliders, and groups add up in order', async () => {
    const half = { adjustments: { exposure: 0.5 } };
    const [doubled = 0, untouched = 0] = await brightnessAt(
      [maskGroup([LEFT_HALF], { ...half, amount: 2 })],
      quarters,
    );
    expect(Math.abs(doubled - ONE_STOP_UP)).toBeLessThanOrEqual(2);
    expect(untouched).toBe(GREY_LEVEL);

    const [both = 0, top = 0] = await brightnessAt(
      [maskGroup([LEFT_HALF], half), maskGroup([TOP_HALF], half)],
      quarters,
    );
    expect(Math.abs(both - doubled)).toBeLessThanOrEqual(2);
    expect(Math.abs(top - HALF_A_STOP_UP)).toBeLessThanOrEqual(3);

    // The second group only finds pixels as bright as the first one made them.
    const bright = { ...EVERYWHERE, min: 0.6 };
    const [again = 0, dark = 0] = await brightnessAt(
      [maskGroup([LEFT_HALF]), maskGroup([bright], { adjustments: { exposure: -1 } })],
      quarters,
    );
    expect(Math.abs(again - GREY_LEVEL)).toBeLessThanOrEqual(3);
    expect(dark).toBe(GREY_LEVEL);
  });

  test('masks lie on the photo before its crop', async () => {
    const row = Array.from({ length: WIDTH }, () => GREY);
    const crop = { angle: 0, bottom: 1, left: 0.25, right: 0.75, top: 0 };
    const colorAt = await renderMasks(row, [maskGroup([LEFT_HALF])], { crop });
    expect((await colorAt(12, 24))[1]).toBeGreaterThanOrEqual(ONE_STOP_UP - 2);
    await expect(colorAt(36, 24)).resolves.toEqual(GREY);
  });
});

describe('sliders', () => {
  test('exposure, temperature, tint and saturation', async () => {
    const [darker = GREY] = await adjust([GREY], { exposure: -1 });
    expect(darker[1]).toBeLessThan(GREY_LEVEL - 30);
    const [warm = GREY] = await adjust([GREY], { temperature: 50 });
    expect(warm[0]).toBeGreaterThan(warm[2] + 15);
    const [magenta = GREY] = await adjust([GREY], { tint: 60 });
    expect((magenta[0] + magenta[2]) / 2).toBeGreaterThan(magenta[1] + 8);
    const [grey = GREY] = await adjust([[200, 60, 50]], { saturation: -100 });
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThanOrEqual(1);
  });

  test('contrast, highlights and shadows', async () => {
    const tones: Color[] = [
      [50, 50, 50],
      [210, 210, 210],
    ];
    const [dark = GREY, bright = GREY] = await adjust(tones, { contrast: 60 });
    expect(dark[1]).toBeLessThan(47);
    expect(bright[1]).toBeGreaterThan(213);
    const [lifted = GREY, held = GREY] = await adjust(tones, { highlights: -100, shadows: 100 });
    expect(lifted[1]).toBeGreaterThan(65);
    expect(held[1]).toBeLessThan(195);
  });

  test('clarity strengthens or softens detail', async () => {
    const stripes = Array.from({ length: WIDTH / 4 }, (): Color[] => [
      [105, 105, 105],
      [105, 105, 105],
      [130, 130, 130],
      [130, 130, 130],
    ]).flat();
    const differenceWith = async (clarity: number) => {
      const colorAt = await renderMasks(stripes, [
        maskGroup([EVERYWHERE], { adjustments: { clarity } }),
      ]);
      // Two neighboring stripes near the middle.
      return (await colorAt(50, 24))[1] - (await colorAt(48, 24))[1];
    };
    await expect(differenceWith(100)).resolves.toBeGreaterThan(31);
    await expect(differenceWith(-100)).resolves.toBeLessThan(19);
  });

  test('luminance noise and sharpness are accepted, but change nothing', async () => {
    const adjustments = { luminanceNoise: 40, sharpness: -30 };
    await expect(adjust([GREY], adjustments)).resolves.toEqual([GREY]);
  });
});

const { NaN: notANumber, POSITIVE_INFINITY: infinite } = Number;

test.for<{ name: string; mask: MaskGroup }>([
  { mask: maskGroup([LEFT_HALF], { amount: notANumber }), name: 'amount' },
  { mask: maskGroup([LEFT_HALF], { adjustments: { clarity: infinite } }), name: 'slider' },
  { mask: maskGroup([{ ...LEFT_HALF, fullX: infinite }]), name: 'gradient' },
  {
    mask: maskGroup([
      {
        ...ADDED,
        dabs: [{ centerX: 0, centerY: 0, feather: 0, flow: notANumber, radius: 0.1 }],
        kind: 'brush',
      },
    ]),
    name: 'dab',
  },
  { mask: maskGroup([{ ...EVERYWHERE, min: notANumber }]), name: 'luminance range' },
  {
    mask: maskGroup([{ ...ADDED, amount: 0.5, kind: 'color-range', samples: [[0, infinite, 0]] }]),
    name: 'color sample',
  },
])('rejects a $name that isn’t a number', async ({ mask }) => {
  await expect(renderMasks([GREY], [mask])).rejects.toThrow('mask settings must be numbers');
});
