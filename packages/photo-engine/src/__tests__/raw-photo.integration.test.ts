import { expectColor } from './expect-color';
import { makeDng, makeGreyScan } from './make-tiffs';
import { extractRawPreview, renderPhoto } from '@prism/photo-engine';
import sharp from 'sharp';
import { expect, test } from 'vitest';

/** EXIF's orientation of a photo taken with the camera turned: a quarter turn makes it upright. */
const ON_ITS_SIDE = 6;

/** A photo that is red, with a blue right half as the sensor lies, which is its lower half upright. */
async function redAndBlueDng() {
  const [width, height] = [96, 64];
  const preview = await sharp({ create: { background: '#ff0000', channels: 3, height, width } })
    .jpeg()
    .toBuffer();
  const dng = makeDng({
    colorAt: (column) => (column < width / 2 ? [1, 0, 0] : [0, 0, 1]),
    height,
    orientation: ON_ITS_SIDE,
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

test('renders the sensor’s data upright, cropped, straightened and in Display P3', async () => {
  const { dng } = await redAndBlueDng();
  await expect(renderPhoto(dng, { halfSize: true, type: 'image/webp' })).resolves.toMatchObject({
    height: 48,
    width: 32,
  });
  const crop = { angle: 5, bottom: 0.9, left: 0.2, right: 0.8, top: 0.1 };
  const rendered = await renderPhoto(dng, { crop, quality: 100, type: 'image/webp' });
  expect(rendered).toMatchObject({ height: 73, type: 'image/webp', width: 45 });
  // Pure sRGB red and blue, as Display P3 writes them.
  await expectColor(rendered.data, [0.5, 0.2], [234, 51, 35]);
  await expectColor(rendered.data, [0.5, 0.8], [0, 0, 245]);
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
  const asShot = await renderPhoto(dng, { quality: 100, type: 'image/jpeg' });
  await expectColor(asShot.data, [0.25, 0.5], [124, 124, 124]);
  await expectColor(await renderAt(3000), [0.25, 0.5], [124, 124, 124]);
  // Under daylight's setting the card is as orange as the bulb: 0.35, 0.17 and 0.05 in linear sRGB,
  // as bright as before. The lamp still has no color to show.
  const inDaylight = await renderAt(6504);
  await expectColor(inDaylight, [0.25, 0.5], [154, 116, 74]);
  await expectColor(inDaylight, [0.75, 0.5], [255, 255, 255]);
});
