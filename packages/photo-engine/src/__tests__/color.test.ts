import type { Color } from './expect-color';
import { GREY, renderPatches } from './render-colors';
import type { ColorAdjustment } from '@prism/photo-engine';
import { describe, expect, test } from 'vitest';

const RED: Color = [200, 60, 50];
const SKIN: Color = [224, 172, 140];
const GREEN: Color = [70, 150, 60];
const AQUA: Color = [90, 230, 230];
const TURQUOISE: Color = [90, 190, 220];
const SKY: Color = [110, 160, 220];
const BLACK: Color = [0, 0, 0];
const WHITE: Color = [255, 255, 255];

/** How far a color is from grey. */
function strengthOf(color: Color): number {
  return Math.max(...color) - Math.min(...color);
}

function brightnessOf([red, green, blue]: Color): number {
  return 0.23 * red + 0.69 * green + 0.08 * blue;
}

/** How each of `patches` looks without and with `color`. */
async function beforeAndAfter(patches: Color[], color: ColorAdjustment) {
  const before = await renderPatches(patches, {});
  const after = await renderPatches(patches, { color });
  return before.map((was, index) => ({ is: after[index] ?? BLACK, was }));
}

/** How many times as strong `color` makes each of `patches`. */
async function gains(patches: Color[], color: ColorAdjustment): Promise<number[]> {
  const pairs = await beforeAndAfter(patches, color);
  return pairs.map(({ is, was }) => strengthOf(is) / strengthOf(was));
}

describe('vibrance and saturation', () => {
  // Of the same hue.
  const [paleBlue, strongBlue]: [Color, Color] = [
    [120, 135, 155],
    [40, 90, 220],
  ];

  test('vibrance changes pale colors most, and skin less', async () => {
    const [pale = 0, strong = 0, skin = 0] = await gains([paleBlue, strongBlue, SKIN], {
      vibrance: 80,
    });
    expect(pale).toBeGreaterThan(1.3);
    expect(strong).toBeGreaterThan(0.99);
    expect(pale - 1).toBeGreaterThan(3 * (strong - 1));
    expect(skin).toBeGreaterThan(1);
    expect(pale - 1).toBeGreaterThan(2 * (skin - 1));
    // Even all the way down it leaves some color.
    const [faded = 0] = await gains([RED], { vibrance: -100 });
    expect(faded).toBeGreaterThan(0.3);
    expect(faded).toBeLessThan(0.95);
  });

  test('saturation changes all colors, down to grey, and keeps strong ones apart', async () => {
    const [pale = 0, skin = 0] = await gains([paleBlue, SKIN], { saturation: 50 });
    expect(pale).toBeGreaterThan(1.3);
    expect(skin).toBeGreaterThan(1.2);

    const greys = await renderPatches([RED, SKIN, SKY], { color: { saturation: -100 } });
    expect(Math.max(...greys.map((color) => strengthOf(color)))).toBeLessThanOrEqual(1);

    const reds: Color[] = [
      [200, 60, 50],
      [200, 40, 30],
    ];
    const [weaker = RED, stronger = RED] = await renderPatches(reds, { color: { saturation: 60 } });
    expect(strengthOf(stronger)).toBeGreaterThan(strengthOf(weaker) + 3);
  });
});

/** The red and blue of a green whose hue the color mixer turned. */
async function renderGreen(hue: number) {
  const color = { hsl: { green: { hue } } };
  const [[red, , blue] = BLACK] = await renderPatches([GREEN], { color });
  return { blue, red };
}

describe('the color mixer', () => {
  test('changes the band it is for, and fades out towards its neighbors', async () => {
    const pairs = await beforeAndAfter([SKY, TURQUOISE, AQUA, GREEN, GREY], {
      hsl: { blue: { luminance: -100 } },
    });
    const [blue = 0, turquoise = 0, aqua = 0, green = 0, grey = 0] = pairs.map(
      ({ is, was }) => 1 - brightnessOf(is) / brightnessOf(was),
    );
    expect(blue).toBeGreaterThan(0.2);
    expect(turquoise).toBeGreaterThan(0.1);
    expect(turquoise).toBeLessThan(blue);
    for (const other of [aqua, green, grey]) {
      expect(Math.abs(other)).toBeLessThan(0.02);
    }
  });

  test('turns a hue towards its neighbor on either side', async () => {
    const [towardsYellow, same, towardsAqua] = [
      await renderGreen(-100),
      await renderGreen(0),
      await renderGreen(100),
    ];
    expect(towardsYellow.red).toBeGreaterThan(same.red + 15);
    expect(towardsAqua.blue).toBeGreaterThan(same.blue + 15);
    expect(towardsAqua.red).toBeLessThan(same.red);
  });

  test('takes the color out of one band only', async () => {
    const [red = 1, sky = 0] = await gains([[210, 60, 90], SKY], {
      hsl: { red: { saturation: -100 } },
    });
    expect(red).toBeLessThan(0.35);
    expect(sky).toBeCloseTo(1, 1);
  });
});

test('black and white ignores the color sliders, and its mixer tells hues apart', async () => {
  const patches = [RED, SKY, GREY];
  const plain = await renderPatches(patches, { color: { convertToGrayscale: true } });
  expect(Math.max(...plain.map((color) => strengthOf(color)))).toBe(0);
  const ignoring = { convertToGrayscale: true, hsl: { red: { luminance: 100 } }, saturation: 50 };
  await expect(renderPatches(patches, { color: ignoring })).resolves.toEqual(plain);

  const [red = BLACK, sky = BLACK, grey = BLACK] = await renderPatches(patches, {
    color: { convertToGrayscale: true, grayMixer: { blue: -80, red: 80 } },
  });
  expect(red[0]).toBeGreaterThan((plain[0]?.[0] ?? 0) + 20);
  expect(sky[0]).toBeLessThan((plain[1]?.[0] ?? 0) - 40);
  expect(grey).toEqual(plain[2]);
});

/** How much warmer than grey a color is: more red than blue. */
function warmthOf([red, , blue]: Color): number {
  return red - blue;
}

/** How warm orange highlights make a middle grey. */
async function warmthOfTintedGrey(balance: number): Promise<number> {
  const color = { colorGrading: { balance, highlightHue: 40, highlightSat: 60 } };
  const [middle = GREY] = await renderPatches([GREY], { color });
  return warmthOf(middle);
}

describe('color grading', () => {
  const DARK: Color = [50, 50, 50];
  const BRIGHT: Color = [210, 210, 210];

  test.for([false, true])('tints each range of tones, in black and white: %s', async (isGrey) => {
    const [black = GREY, dark = GREY, middle = GREY, bright = GREY, white = GREY] =
      await renderPatches([BLACK, DARK, [105, 105, 105], BRIGHT, WHITE], {
        color: {
          colorGrading: {
            highlightHue: 40,
            highlightSat: 60,
            midtoneHue: 120,
            midtoneSat: 60,
            shadowHue: 230,
            shadowSat: 60,
          },
          convertToGrayscale: isGrey,
        },
      });
    expect(warmthOf(dark)).toBeLessThan(-15);
    expect(middle[1]).toBeGreaterThan(Math.max(middle[0], middle[2]) + 10);
    expect(warmthOf(bright)).toBeGreaterThan(15);
    // Black and white stay clean.
    expect(Math.max(strengthOf(black), strengthOf(white))).toBeLessThanOrEqual(2);
  });

  test('balance moves where the highlights start, and luminance brightens a range', async () => {
    const warmth = await warmthOfTintedGrey(80);
    expect(warmth).toBeGreaterThan((await warmthOfTintedGrey(-80)) + 15);

    const [dark = BLACK, bright = BLACK] = await renderPatches([DARK, BRIGHT], {
      color: { colorGrading: { shadowLum: 100 } },
    });
    expect(dark[1]).toBeGreaterThan(DARK[1] + 8);
    expect(bright).toEqual(BRIGHT);
  });
});
