import { expectColor, readMiddleRow } from './expect-color';
import { maskGroup } from './render-masks';
import { type PhotoCrop, renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import sharp, { type Sharp } from 'sharp';
import { describe, expect, test } from 'vitest';

// Renders far smaller than the photo, which decode a JPEG at a smaller size, or shrink the photo before
// its edits.

const [WIDTH, HEIGHT] = [1600, 400];
const RED = '#ff0000';
const BLUE = '#0000ff';
// The same two colors in Display P3's numbers.
const P3_RED = [234, 51, 35];
const P3_BLUE = [0, 0, 245];

const THUMBNAIL = { maxEdge: 100, quality: 100, type: 'image/jpeg' } as const;

/** A photo that is red with a blue right half, twice as wide as tall. */
function halves(width = WIDTH): Sharp {
  const [height, half] = [width / 2, width / 2];
  const create = { background: BLUE, channels: 3, height, width: half } as const;
  return sharp({ create: { background: RED, channels: 3, height, width } }).composite([
    { input: { create }, left: half, top: 0 },
  ]);
}

/** A large photo of dark and bright upright stripes, each 4 pixels wide. */
function stripes(): Sharp {
  const row = Buffer.from(
    [...Array.from({ length: WIDTH }).keys()].map((column) => (column % 8 < 4 ? 60 : 200)),
  );
  const pixels = Buffer.concat(Array.from({ length: HEIGHT }, () => row));
  return sharp(pixels, { raw: { channels: 1, height: HEIGHT, width: WIDTH } }).toColourspace(
    'srgb',
  );
}

describe('a small render of a large JPEG', () => {
  test('is turned upright by its EXIF orientation', async () => {
    const photo = await halves().withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const rendered = await renderPhoto(photo, THUMBNAIL);
    expect(rendered).toMatchObject({ height: 100, width: 50 });
    await expectColor(rendered.data, [0.5, 0.25], P3_RED);
    await expectColor(rendered.data, [0.5, 0.75], P3_BLUE);
  });

  test('has the colors of its ICC profile', async () => {
    const photo = await halves().withIccProfile('p3').jpeg({ quality: 100 }).toBuffer();
    const { data } = await renderPhoto(photo, THUMBNAIL);
    await expectColor(data, [0.25, 0.5], P3_RED);
    await expectColor(data, [0.75, 0.5], P3_BLUE);
  });

  test.for(['cmyk', 'b-w'] as const)('can be made of one in %s', async (colors) => {
    const photo = await halves(400).toColourspace(colors).jpeg().toBuffer();
    await expect(renderPhoto(photo, THUMBNAIL)).resolves.toMatchObject({ height: 50, width: 100 });
  });

  test('fails for a damaged one and leaves the process running', async () => {
    const photo = await halves().jpeg().toBuffer();
    const cutInItsHeader = photo.subarray(0, 100);
    await expect(renderPhoto(cutInItsHeader, THUMBNAIL)).rejects.toThrow("Can't decode this photo");
    await expect(renderPhoto(photo, THUMBNAIL)).resolves.toMatchObject({ width: 100 });
  });

  test('shows what is left of one that ends early', async () => {
    const photo = await halves().jpeg().toBuffer();
    const { data } = await renderPhoto(photo.subarray(0, photo.length / 2), THUMBNAIL);
    await expectColor(data, [0.25, 0.1], P3_RED);
  });
});

const EDITS = { tone: { contrast: 10 } };
// 200 × 40 pixels of the photo, so the finished image has half as many along each edge.
const TIGHT = { angle: 0, bottom: 0.5, left: 0.4, right: 0.525, top: 0.4 };
// 100 × 40 pixels.
const TIGHTER = { ...TIGHT, right: 0.4625 };
// 71 × 99 pixels, turned so far that its top left corner lies right of its bottom right one.
const TURNED = { angle: 45, bottom: 0.65, left: 0.50625, right: 0.49375, top: 0.35 };

test.for<{
  crop: PhotoCrop;
  edits: Partial<RenderPhotoOptions>;
  format: 'jpeg' | 'png';
  longerEdge: number;
}>([
  { crop: TIGHT, edits: {}, format: 'jpeg', longerEdge: 100 },
  { crop: TIGHTER, edits: EDITS, format: 'jpeg', longerEdge: 100 },
  { crop: TIGHTER, edits: EDITS, format: 'png', longerEdge: 100 },
  { crop: TURNED, edits: EDITS, format: 'jpeg', longerEdge: 99 },
])(
  'keeps the detail in a tight crop of a $format at $crop.angle° with $edits',
  async ({ crop, edits, format, longerEdge }) => {
    const photo = await stripes().toFormat(format).toBuffer();
    const { data, height, width } = await renderPhoto(photo, { ...THUMBNAIL, ...edits, crop });
    expect(Math.max(width, height)).toBe(longerEdge);
    const levels = (await readMiddleRow(data)).map(([, green]) => green);
    expect(Math.min(...levels)).toBeLessThan(80);
    expect(Math.max(...levels)).toBeGreaterThan(180);
  },
);

test('edits a photo made smaller first as it does the whole one', async () => {
  const photo = await stripes().blur(40).png().toBuffer();
  const rightHalf = { fullX: 0.6, fullY: 0, zeroX: 0.4, zeroY: 0 };
  const edits = {
    masks: [maskGroup([{ ...rightHalf, inverted: false, kind: 'linear', op: 'add' }])],
    tone: { exposure: 0.5, highlights: -50, shadows: 50 },
  };
  const small = await renderPhoto(photo, { ...THUMBNAIL, ...edits });
  const whole = await renderPhoto(photo, { ...edits, quality: 100, type: 'image/jpeg' });
  const wholeRow = await readMiddleRow(whole.data);
  for (const across of [0.1, 0.45, 0.55, 0.9]) {
    const expected = wholeRow[Math.floor(across * WIDTH)] ?? [];
    await expectColor(small.data, [across, 0.5], expected);
  }
});
