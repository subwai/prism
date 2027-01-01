import { expectColor, readColor } from './expect-color';
import { makeDng, makeGreyScan } from './make-tiffs';
import { extractRawPreview, renderPhoto } from '@prism/photo-engine';
import sharp from 'sharp';
import { expect, test } from 'vitest';

/** EXIF's orientation of a photo taken with the camera turned: a quarter turn makes it upright. */
const ON_ITS_SIDE = 6;

// The strongest sRGB red and blue, as Display P3 writes them once the curve of a finished photo has
// brightened them.
const P3_RED = [255, 55, 29];
const P3_BLUE = [0, 0, 255];

/** A photo that is red, with a blue right half as the sensor lies. */
async function redAndBlueDng(orientation = ON_ITS_SIDE) {
  const [width, height] = [96, 64];
  const preview = await sharp({ create: { background: '#ff0000', channels: 3, height, width } })
    .jpeg()
    .toBuffer();
  const dng = makeDng({
    colorAt: (column) => (column < width / 2 ? [1, 0, 0] : [0, 0, 1]),
    height,
    orientation,
    preview,
    width,
  });
  return { dng, preview };
}

test('extracts the embedded preview, with the orientation to turn it upright', async () => {
  const { dng, preview } = await redAndBlueDng();
  const extracted = (await extractRawPreview(dng)) ?? Buffer.alloc(0);
  await expect(sharp(extracted).metadata()).resolves.toMatchObject({
    format: 'jpeg',
    height: 64,
    orientation: ON_ITS_SIDE,
    width: 96,
  });
  // The camera's own JPEG, not one encoded again.
  expect(extracted.includes(preview.subarray(2))).toBe(true);
  await expect(
    extractRawPreview(makeDng({ colorAt: () => [1, 1, 1], height: 64, orientation: 1, width: 96 })),
  ).resolves.toBeNull();
});

test('renders the sensor’s data upright, straightened and in Display P3', async () => {
  const { dng } = await redAndBlueDng();
  await expect(renderPhoto(dng, { halfSize: true, type: 'image/webp' })).resolves.toMatchObject({
    height: 48,
    width: 32,
  });
  const crop = { angle: 5, bottom: 0.8, left: 0.1, right: 0.9, top: 0.2 };
  const rendered = await renderPhoto(dng, { crop, quality: 100, type: 'image/webp' });
  expect(rendered).toMatchObject({ height: 80, type: 'image/webp', width: 32 });
  await expectColor(rendered.data, [0.5, 0.2], P3_RED);
  await expectColor(rendered.data, [0.5, 0.8], P3_BLUE);
});

test.for<{ blueAt: [number, number]; orientation: number; redAt: [number, number] }>([
  { blueAt: [0.9, 0.5], orientation: 1, redAt: [0.1, 0.5] },
  { blueAt: [0.1, 0.5], orientation: 3, redAt: [0.9, 0.5] },
  { blueAt: [0.5, 0.9], orientation: 6, redAt: [0.5, 0.1] },
  { blueAt: [0.5, 0.1], orientation: 8, redAt: [0.5, 0.9] },
])('measures a crop on the sensor as it lies, with orientation $orientation', async (turned) => {
  const { dng } = await redAndBlueDng(turned.orientation);
  // 48 × 16 pixels of the sensor, two thirds of them red.
  const crop = { angle: 0, bottom: 0.5, left: 1 / 6, right: 2 / 3, top: 0.25 };
  const { data, height, width } = await renderPhoto(dng, {
    crop,
    quality: 100,
    type: 'image/webp',
  });
  expect([width, height]).toEqual(turned.orientation < 5 ? [48, 16] : [16, 48]);
  await expectColor(data, turned.redAt, P3_RED);
  await expectColor(data, turned.blueAt, P3_BLUE);
  // The middle of the crop lies in the red half.
  await expectColor(data, [0.5, 0.5], P3_RED);
});

test('keeps the part of the sensor the camera’s own JPEG shows', async () => {
  const [width, height] = [200, 136];
  const previewSize = [196, 132] as const;
  const preview = await sharp({
    create: { background: '#ff0000', channels: 3, height: previewSize[1], width: previewSize[0] },
  })
    .jpeg()
    .toBuffer();
  // The sensor's first two columns are left out, and the red filters stay red.
  const dng = makeDng({
    colorAt: (column) => (column < 2 ? [0, 0, 1] : [1, 0, 0]),
    height,
    orientation: 1,
    preview,
    previewSize,
    width,
  });
  const rendered = await renderPhoto(dng, { quality: 100, type: 'image/webp' });
  expect(rendered).toMatchObject({ height: 132, width: 196 });
  await expectColor(rendered.data, [0.5, 0.5], P3_RED);
});

test('brightens a photo by as much as its file asks for', async () => {
  const greyCard = {
    colorAt: () => [0.1, 0.1, 0.1] as const,
    height: 64,
    orientation: 1,
    width: 96,
  } as const;
  const output = { quality: 100, type: 'image/jpeg' } as const;
  const asked = await renderPhoto(makeDng({ ...greyCard, baselineExposure: 1 }), output);
  const brightened = await renderPhoto(makeDng(greyCard), { ...output, tone: { exposure: 1 } });
  expect(asked.data.equals(brightened.data)).toBe(true);
  const plain = await renderPhoto(makeDng(greyCard), output);
  expect(asked.data.equals(plain.data)).toBe(false);
});

test('rejects bytes that are not a photo, and a RAW photo missing its end', async () => {
  const { dng } = await redAndBlueDng();
  const notPhoto = Buffer.alloc(4096, 'not a photo');
  await expect(extractRawPreview(notPhoto)).rejects.toThrow('not a RAW photo');
  await expect(renderPhoto(notPhoto, { type: 'image/jpeg' })).rejects.toThrow();
  await expect(renderPhoto(dng.subarray(0, 4000), { type: 'image/jpeg' })).rejects.toThrow();
});

test('reads a black-and-white scan as an ordinary photo', async () => {
  const scan = makeGreyScan(64);
  // LibRaw takes it for a sensor's data, and would show it far too bright.
  await expect(extractRawPreview(scan)).resolves.toBeNull();
  const { data } = await renderPhoto(scan, { type: 'image/jpeg' });
  await expectColor(data, [0.5, 0.5], [128, 128, 128]);
});

test('measures an absolute white balance from the light the camera chose', async () => {
  // A grey card and a blown-out lamp, in the orange light of a 3000 K bulb.
  const bulb = [1, 0.4772, 0.1538] as const;
  const dng = makeDng({
    asShotNeutral: bulb,
    colorAt: (column) => (column < 48 ? [0.2, 0.2 * bulb[1], 0.2 * bulb[2]] : [1, 1, 1]),
    height: 64,
    orientation: 1,
    width: 96,
  });
  const renderAt = async (temperature: number) => {
    const whiteBalance = { kind: 'absolute', temperature, tint: 0 } as const;
    const { data } = await renderPhoto(dng, { quality: 100, type: 'image/jpeg', whiteBalance });
    return data;
  };
  // A fifth of the scene's light, which the curve of a finished photo brightens.
  const asShot = await renderPhoto(dng, { quality: 100, type: 'image/jpeg' });
  await expectColor(asShot.data, [0.25, 0.5], [174, 174, 174]);
  await expectColor(await renderAt(3000), [0.25, 0.5], [174, 174, 174]);
  // Under daylight's setting the card is as orange as the bulb. The lamp still has no color to show.
  const inDaylight = await renderAt(6504);
  const [red, green, blue] = await readColor(inDaylight, 24, 32);
  expect(red - green).toBeGreaterThan(40);
  expect(green - blue).toBeGreaterThan(40);
  await expectColor(inDaylight, [0.75, 0.5], [255, 255, 255]);
});

const FILTERS = [
  { filters: [0, 1, 1, 2], name: 'red first' },
  { filters: [2, 1, 1, 0], name: 'blue first' },
  { filters: [1, 0, 2, 1], name: 'green, then red' },
  { filters: [1, 2, 0, 1], name: 'green, then blue' },
];

test.each(FILTERS)('finds the colors behind filters with $name', async ({ filters }) => {
  // The sensor ends in the middle of its pattern, as some do.
  const [width, height] = [97, 65];
  const dng = makeDng({
    colorAt: (column, row) => {
      if (row >= 32) {
        return [0.2, 0.2, 0.2];
      }
      return column < 48 ? [1, 0, 0] : [0, 0, 1];
    },
    filters,
    height,
    orientation: 1,
    width,
  });
  for (const halfSize of [false, true]) {
    const rendered = await renderPhoto(dng, { halfSize, quality: 100, type: 'image/jpeg' });
    expect(rendered).toMatchObject(halfSize ? { height: 33, width: 49 } : { height, width });
    await expectColor(rendered.data, [0.25, 0.25], P3_RED);
    await expectColor(rendered.data, [0.75, 0.25], P3_BLUE);
    // Up to the last row and both corners, a fifth of the light is the same grey.
    for (const across of [0, 0.5, 0.999]) {
      await expectColor(rendered.data, [across, 0.999], [174, 174, 174]);
    }
  }
});

test('brings back the detail in a cloud that is too bright for green alone', async () => {
  // In daylight, green fills up first here. Red and blue still tell the cloud's two halves apart.
  const sensor = [0.5, 1, 0.6] as const;
  const cloud = (light: number) =>
    [Math.min(1, light * sensor[0]), Math.min(1, light), Math.min(1, light * sensor[2])] as const;
  const dng = makeDng({
    asShotNeutral: sensor,
    colorAt: (column) => (column < 48 ? cloud(1.05) : cloud(1.5)),
    height: 64,
    orientation: 1,
    width: 96,
  });
  for (const halfSize of [false, true]) {
    const { data } = await renderPhoto(dng, {
      halfSize,
      quality: 100,
      tone: { exposure: -1, highlights: -100 },
      type: 'image/jpeg',
    });
    const { height, width } = await sharp(data).metadata();
    const darker = await readColor(data, width / 4, height / 2);
    const brighter = await readColor(data, (width * 3) / 4, height / 2);
    expect(brighter[1] - darker[1]).toBeGreaterThan(15);
    // And it stays grey, where cutting only green off would turn it pink.
    for (const color of [darker, brighter]) {
      expect(Math.max(...color) - Math.min(...color)).toBeLessThan(4);
    }
  }
});

test.each([
  { expected: P3_RED, name: 'that recorded every color', records: 'color' },
  { expected: [255, 255, 255], name: 'from a black-and-white camera', records: 'brightness' },
] as const)('leaves a RAW photo $name to LibRaw', async ({ expected, records }) => {
  const dng = makeDng({
    colorAt: () => (records === 'color' ? [1, 0, 0] : [1, 1, 1]),
    height: 64,
    orientation: 1,
    records,
    width: 96,
  });
  const rendered = await renderPhoto(dng, { quality: 100, type: 'image/jpeg' });
  expect(rendered).toMatchObject({ height: 64, width: 96 });
  await expectColor(rendered.data, [0.5, 0.5], expected);
});
