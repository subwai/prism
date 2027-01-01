import { measureColorDifference } from './color-difference';
import { EXAMPLE_MASKS } from './example-masks';
import { makeDng } from './make-tiffs';
import { ADDED, maskGroup } from './render-masks';
import { gpuStatus, renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';

// The graphics card has its own programs for every edit, so each must give the colors the processor
// does. These run on the computer's own card, and are skipped without one, as on CI's computers.

type Edits = Omit<RenderPhotoOptions, 'acceleration' | 'type'>;

const { available } = await gpuStatus();

/** A photo of every hue across and every brightness down, with fine detail and hard edges. */
function colorfulPhoto(width: number, height: number) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const hue = (column / width) * 6;
      const paleness = (Math.sin(row / 37) + 1) / 2;
      const isDarkTile = (Math.floor(column / 90) + Math.floor(row / 70)) % 3 === 0;
      const isDarkStitch = (Math.floor(column / 2) + Math.floor(row / 2)) % 2 === 0;
      const brightness =
        255 * (1 - row / height) * (isDarkTile ? 0.5 : 1) * (isDarkStitch ? 0.9 : 1);
      for (let channel = 0; channel < 3; channel += 1) {
        const distance = Math.abs(((hue + channel * 2) % 6) - 3) - 1;
        const strength = Math.min(1, Math.max(0, distance));
        pixels[(row * width + column) * 3 + channel] =
          brightness * (strength + (1 - strength) * paleness);
      }
    }
  }
  return sharp(pixels, { raw: { channels: 3, height, width } }).jpeg({ quality: 95 });
}

/** Renders on both, and checks that the images have one size and nearly the same colors. */
async function expectSameOnBoth(photo: Buffer, edits: Edits) {
  const options = { quality: 100, ...edits, type: 'image/jpeg' } as const;
  const onProcessor = await renderPhoto(photo, { ...options, acceleration: 'cpu' });
  const onCard = await renderPhoto(photo, { ...options, acceleration: 'gpu' });
  const { height, width } = onProcessor;
  expect(onCard).toMatchObject({ height, width });
  const { median, percentile95 } = await measureColorDifference(onProcessor.data, onCard.data);
  expect(median).toBeLessThan(0.2);
  expect(percentile95).toBeLessThan(0.5);
  return { height, width };
}

const STRAIGHTENED = { angle: 4, bottom: 0.9, left: 0.1, right: 0.85, top: 0.15 };
const COLOR_GRADING = {
  balance: 20,
  highlightHue: 50,
  highlightLum: 20,
  highlightSat: 40,
  midtoneHue: 120,
  midtoneLum: -10,
  midtoneSat: 20,
  shadowHue: 230,
  shadowLum: -20,
  shadowSat: 50,
};

const EDITS: Record<string, Edits> = {
  'a dark vignette that spares highlights': {
    vignette: { amount: -80, feather: 40, highlights: 70, midpoint: 30, roundness: 50 },
  },
  'a level crop': { crop: { angle: 0, bottom: 0.9, left: 0.2, right: 0.7, top: 0.1 } },
  'a light vignette': { vignette: { amount: 60, roundness: -60 } },
  'a straightened crop': { crop: STRAIGHTENED },
  'black and white': {
    color: { convertToGrayscale: true, grayMixer: { blue: -80, green: -50, red: 60 } },
  },
  'color grading': { color: { colorGrading: COLOR_GRADING } },
  'exposure alone': { tone: { exposure: 1.5 } },
  'no edits': {},
  'strong highlights and shadows': { tone: { highlights: -100, shadows: 100 } },
  'strong highlights and shadows the other way': { tone: { highlights: 100, shadows: -100 } },
  'the color mixer, vibrance and saturation': {
    color: {
      hsl: {
        blue: { hue: 15, luminance: -30, saturation: -40 },
        green: { hue: -40, saturation: 30 },
        orange: { luminance: 20 },
        red: { hue: 20, luminance: 10, saturation: -20 },
      },
      saturation: -20,
      vibrance: 60,
    },
  },
  'the curves for red, green and blue': {
    curves: {
      blue: [
        [0, 10],
        [255, 245],
      ],
      green: [
        [0, 0],
        [100, 85],
        [255, 255],
      ],
      red: [
        [0, 0],
        [128, 140],
        [255, 255],
      ],
    },
  },
  'the curves for the whole photo': {
    curves: {
      parametric: { darks: -30, highlights: -40, lights: 35, shadows: 20 },
      rgb: [
        [0, 5],
        [64, 50],
        [190, 210],
        [255, 250],
      ],
    },
  },
  'the whole tone panel': {
    tone: { blacks: -20, contrast: 25, exposure: 0.6, highlights: -70, shadows: 60, whites: 15 },
  },
  'white balance from sliders': {
    whiteBalance: { kind: 'relative', temperature: 30, tint: -20 },
  },
  'white balance in kelvin': {
    whiteBalance: { kind: 'absolute', temperature: 3200, tint: 20 },
  },
};

/** Every step at once. */
const ALL_EDITS: Edits = {
  ...EDITS['the whole tone panel'],
  ...EDITS['white balance from sliders'],
  ...EDITS['the curves for the whole photo'],
  ...EDITS['a dark vignette that spares highlights'],
  color: {
    ...EDITS['the color mixer, vibrance and saturation']?.color,
    colorGrading: COLOR_GRADING,
  },
};

describe.skipIf(!available)('the graphics card gives the same photo as the processor', () => {
  test.each(Object.entries(EDITS).map(([name, edits]) => ({ edits, name })))(
    'with $name',
    async ({ edits }) => {
      await expectSameOnBoth(await colorfulPhoto(960, 640).toBuffer(), edits);
    },
  );

  test.each(Object.entries(EXAMPLE_MASKS).map(([name, masks]) => ({ masks, name })))(
    'with a mask of $name',
    async ({ masks }) => {
      await expectSameOnBoth(await colorfulPhoto(960, 640).toBuffer(), { masks });
    },
  );

  test('for a photo stored on its side, straightened', async () => {
    const photo = await colorfulPhoto(960, 640).withMetadata({ orientation: 6 }).toBuffer();
    const { height, width } = await expectSameOnBoth(photo, { ...ALL_EDITS, crop: STRAIGHTENED });
    expect(height).toBeGreaterThan(width);
  });

  test('for a photo stored on its side, masked, straightened and shrunk', async () => {
    const photo = await colorfulPhoto(1500, 1000).withMetadata({ orientation: 6 }).toBuffer();
    const { height, width } = await expectSameOnBoth(photo, {
      ...ALL_EDITS,
      crop: STRAIGHTENED,
      masks: EXAMPLE_MASKS['several groups'],
      maxEdge: 900,
    });
    expect(height).toBe(900);
    expect(height).toBeGreaterThan(width);
  });

  test('for a masked photo with a level crop', async () => {
    await expectSameOnBoth(await colorfulPhoto(960, 640).toBuffer(), {
      ...EDITS['a level crop'],
      masks: EXAMPLE_MASKS['several groups'],
    });
  });

  test('for a photo in Display P3', async () => {
    await expectSameOnBoth(
      await colorfulPhoto(960, 640).withIccProfile('p3').toBuffer(),
      ALL_EDITS,
    );
  });

  test('for a RAW photo', async () => {
    const photo = makeDng({
      baselineExposure: 0.5,
      colorAt: (column) => [column / 480, 0.3, 1 - column / 480],
      height: 320,
      orientation: 1,
      width: 480,
    });
    await expectSameOnBoth(photo, { ...ALL_EDITS, masks: EXAMPLE_MASKS['several groups'] });
  });

  test.each([
    { maxEdge: 384, name: 'as a thumbnail', size: { height: 256, width: 384 } },
    { maxEdge: 2560, name: 'as a preview', size: { height: 1707, width: 2560 } },
    { maxEdge: undefined, name: 'at full size', size: { height: 2000, width: 3000 } },
  ])('$name', async ({ maxEdge, size }) => {
    const photo = await colorfulPhoto(3000, 2000).toBuffer();
    await expect(
      expectSameOnBoth(photo, { ...ALL_EDITS, masks: EXAMPLE_MASKS['several groups'], maxEdge }),
    ).resolves.toEqual(size);
  });
});

test.skipIf(!available)('refuses brushes that would fill the card with their dabs', async () => {
  const photo = await colorfulPhoto(3000, 2000).toBuffer();
  const dab = { centerX: 0.5, centerY: 0.5, feather: 0, flow: 1, radius: 2 };
  const dabs = Array.from({ length: 2000 }, () => dab);
  const masks = [maskGroup([{ ...ADDED, dabs, kind: 'brush' }])];
  await expect(
    renderPhoto(photo, { acceleration: 'gpu', masks, type: 'image/jpeg' }),
  ).rejects.toThrow('brushes');
});
