import { expectColor, readMiddleRow } from './expect-color';
import { type PhotoCrop, renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';

const RED = '#ff0000';
const BLUE = '#0000ff';
// The same two colors in Display P3's numbers.
const P3_RED = [234, 51, 35];
const P3_BLUE = [0, 0, 245];

const JPEG = { quality: 100, type: 'image/jpeg' } as const;

/** An image that is red with a blue right half, or bottom half. */
function halves(width: number, height: number, blue: 'right' | 'bottom') {
  const [left, top] = blue === 'right' ? [width / 2, 0] : [0, height / 2];
  const create = {
    background: BLUE,
    channels: 3,
    height: height - top,
    width: width - left,
  } as const;
  return sharp({ create: { background: RED, channels: 3, height, width } }).composite([
    { input: { create }, left, top },
  ]);
}

describe('crop', () => {
  test('keeps the part between its edges', async () => {
    const photo = await halves(80, 40, 'right').png().toBuffer();
    const crop = { angle: 0, bottom: 1, left: 0.25, right: 0.625, top: 0.5 };
    const rendered = await renderPhoto(photo, { ...JPEG, crop });
    expect(rendered).toMatchObject({ height: 20, type: 'image/jpeg', width: 30 });
    // The photo's middle, where blue starts, is two thirds of the way across the crop.
    await expectColor(rendered.data, [0.3, 0.5], P3_RED);
    await expectColor(rendered.data, [0.9, 0.5], P3_BLUE);
  });

  // Lightroom wrote these edges for two photos of 4928 × 3264 pixels it straightened without
  // changing their shape, so the shape shows the frame turns the right way.
  test.for<PhotoCrop>([
    { angle: 0.53, bottom: 1, left: 0.009908, right: 0.990092, top: 0 },
    { angle: -0.121518, bottom: 0.996808, left: 0.000896, right: 0.999104, top: 0.003192 },
  ])('keeps the shape of a photo Lightroom straightened by $angle°', async (crop) => {
    const [width, height] = [4928 / 8, 3264 / 8];
    const photo = await halves(width, height, 'right').png().toBuffer();
    const rendered = await renderPhoto(photo, { ...JPEG, crop });
    expect(rendered.width).toBeLessThan(width);
    expect(Math.abs(rendered.width / rendered.height - width / height)).toBeLessThan(0.004);
  });

  test('turns the frame clockwise, so the photo turns the other way', async () => {
    const photo = await halves(100, 100, 'bottom').png().toBuffer();
    // A square frame standing on its corner: its own top left corner is at the photo's top.
    const crop = { angle: 45, bottom: 0.9, left: 0.5, right: 0.5, top: 0.1 };
    const rendered = await renderPhoto(photo, { ...JPEG, crop });
    expect(rendered).toMatchObject({ height: 57, width: 57 });
    await expectColor(rendered.data, [0.1, 0.1], P3_RED);
    await expectColor(rendered.data, [0.1, 0.5], P3_RED);
    await expectColor(rendered.data, [0.9, 0.5], P3_BLUE);
  });

  test('is measured on the photo as it is stored, before its EXIF orientation', async () => {
    // Stored on its side: orientation 6 turns it a quarter clockwise, which brings blue to the bottom.
    const photo = await halves(80, 40, 'right').withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const crop = { angle: 0, bottom: 1, left: 0.25, right: 1, top: 0.2 };
    const rendered = await renderPhoto(photo, { ...JPEG, crop });
    expect(rendered).toMatchObject({ height: 60, width: 32 });
    // The photo's middle, where blue starts, is a third of the way down the crop.
    await expectColor(rendered.data, [0.5, 0.2], P3_RED);
    await expectColor(rendered.data, [0.5, 0.5], P3_BLUE);
  });
});

test.for([
  { edge: 20, height: 10, width: 20 },
  { edge: 500, height: 40, width: 80 },
])('fits the longer edge in $edge pixels without enlarging', async ({ edge, height, width }) => {
  const photo = await halves(80, 40, 'right').png().toBuffer();
  await expect(renderPhoto(photo, { ...JPEG, maxEdge: edge })).resolves.toMatchObject({
    height,
    width,
  });
});

test('shrinks without a black outline on the dark side of an edge', async () => {
  const create = { background: '#3c3c3c', channels: 3, height: 40, width: 803 } as const;
  const bright = { create: { ...create, background: '#ebebeb', width: 400 } };
  const photo = await sharp({ create })
    .composite([{ input: bright, left: 403, top: 0 }])
    .png()
    .toBuffer();
  const { data } = await renderPhoto(photo, { ...JPEG, maxEdge: 200 });
  const darkest = Math.min(...(await readMiddleRow(data)).flat());
  expect(darkest).toBeGreaterThan(35);
});

test.for(['image/jpeg', 'image/webp'] as const)('tags %s as Display P3', async (type) => {
  const photo = await halves(80, 40, 'right').png().toBuffer();
  const { data } = await renderPhoto(photo, { quality: 100, type });
  const { format, icc } = await sharp(data).metadata();
  expect(`image/${format}`).toBe(type);
  // An ICC profile keeps its name as big-endian UTF-16.
  expect(icc?.includes(Buffer.from('Display P3', 'utf16le').swap16())).toBe(true);
  await expectColor(data, [0.25, 0.5], P3_RED);
});

const WHOLE = { angle: 0, bottom: 1, left: 0, right: 1, top: 0 };

test.for<{ error: string; options: Partial<RenderPhotoOptions> }>([
  { error: 'between 0 and 1', options: { crop: { ...WHOLE, right: 1.2 } } },
  { error: 'between 0 and 1', options: { crop: { ...WHOLE, top: Number.NaN } } },
  { error: 'between -45 and 45', options: { crop: { ...WHOLE, angle: 46 } } },
  { error: 'crop is empty', options: { crop: { ...WHOLE, left: 0.5, right: 0.5 } } },
  { error: 'maxEdge', options: { maxEdge: 0 } },
  { error: 'quality', options: { quality: 101 } },
  {
    error: 'acceleration',
    options: { acceleration: 'fast' as unknown as RenderPhotoOptions['acceleration'] },
  },
])('rejects $options', async ({ error, options }) => {
  const photo = await halves(8, 8, 'right').png().toBuffer();
  await expect(renderPhoto(photo, { ...JPEG, ...options })).rejects.toThrow(error);
});
