import { type Color, readColor } from './expect-color';
import { photoOf } from './render-colors';
import { renderPhoto, type RenderPhotoOptions, type VignetteAdjustment } from '@prism/photo-engine';
import { expect, test } from 'vitest';

const GREY = 118;

/** How bright an evenly grey photo of 96 × 64 pixels is in some places once rendered. */
async function renderGrey(
  vignette: VignetteAdjustment,
  { level = GREY, ...options }: Partial<RenderPhotoOptions> & { level?: number } = {},
) {
  const colors = Array.from({ length: 96 }, (): Color => [level, level, level]);
  const photo = await photoOf(colors, 64);
  const { data, height, width } = await renderPhoto(photo, {
    ...options,
    quality: 100,
    type: 'image/jpeg',
    vignette,
  });
  const levelAt = async (column: number, row: number) => {
    const [, green] = await readColor(data, column, row);
    return green;
  };
  return {
    bottomRight: await levelAt(width - 1, height - 1),
    center: await levelAt(width / 2, height / 2),
    leftEdge: await levelAt(0, height / 2),
    topEdge: await levelAt(width / 2, 0),
    topLeft: await levelAt(0, 0),
  };
}

test('darkens or brightens the corners, and leaves the center', async () => {
  const dark = await renderGrey({ amount: -50 });
  expect(dark.center).toBe(GREY);
  expect(dark.topLeft).toBeLessThan(GREY - 40);
  expect(dark.leftEdge).toBeGreaterThan(dark.topLeft + 10);

  const bright = await renderGrey({ amount: 50 });
  expect(bright.center).toBe(GREY);
  expect(bright.topLeft).toBeGreaterThan(GREY + 25);
});

test('darkens bright tones less than dark ones, as less light on the scene does', async () => {
  const bright = await renderGrey({ amount: -50 }, { level: 200 });
  const middle = await renderGrey({ amount: -50 });
  expect(bright.topLeft / 200).toBeGreaterThan(middle.topLeft / GREY + 0.1);
});

test('follows the frame of the cropped photo', async () => {
  // The bottom right quarter, whose top left corner is the center of the photo.
  const crop = { angle: 0, bottom: 1, left: 0.5, right: 1, top: 0.5 };
  const { bottomRight, center, topLeft } = await renderGrey({ amount: -50 }, { crop });
  expect(center).toBe(GREY);
  expect(topLeft).toBeLessThan(GREY - 40);
  expect(Math.abs(topLeft - bottomRight)).toBeLessThanOrEqual(1);
});

test('spares highlights when asked to', async () => {
  const bright = { level: 240 };
  const plain = await renderGrey({ amount: -50 }, bright);
  const spared = await renderGrey({ amount: -50, highlights: 100 }, bright);
  expect(plain.topLeft).toBeLessThan(170);
  expect(spared.topLeft).toBeGreaterThan(200);
});

test('midpoint, feather and roundness shape it', async () => {
  const plain = await renderGrey({ amount: -50 });
  const furtherOut = await renderGrey({ amount: -50, midpoint: 90 });
  expect(furtherOut.topLeft).toBeGreaterThan(plain.topLeft + 10);

  // With a hard edge, what is inside it isn't darkened at all.
  const hard = await renderGrey({ amount: -50, feather: 0, midpoint: 60 });
  expect(hard).toMatchObject({ center: GREY, leftEdge: GREY });
  expect(Math.abs(hard.topLeft - plain.topLeft)).toBeLessThanOrEqual(2);

  // An ellipse is as dark at the middle of every edge, a rectangle is darker there, and a circle
  // leaves out the longer edges, which are nearer.
  expect(Math.abs(plain.leftEdge - plain.topEdge)).toBeLessThanOrEqual(2);
  const rectangle = await renderGrey({ amount: -50, roundness: -100 });
  expect(rectangle.topEdge).toBeLessThan(plain.topEdge - 10);
  const circle = await renderGrey({ amount: -50, roundness: 100 });
  expect(circle.topEdge).toBeGreaterThan(circle.leftEdge + 10);
});
