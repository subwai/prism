import { fillsFrame, FRAME_HEIGHT, FRAME_WIDTH, generateFramePicture } from '#frame-picture';
import sharp from 'sharp';
import { expect, test } from 'vitest';

const BLUE = '#2d6ea3';

function photo(width: number, height: number) {
  return sharp({ create: { background: BLUE, channels: 3, height, width } });
}

/** The colour at a point of a picture, as `[red, green, blue]`. */
async function colorAt(picture: Uint8Array, left: number, top: number) {
  const pixel = await sharp(picture).extract({ height: 1, left, top, width: 1 }).raw().toBuffer();
  return [...pixel];
}

test('fills the screen with photos from cameras and phones held sideways, and nothing else', () => {
  expect(fillsFrame({ height: 9, width: 16 })).toBe(true);
  expect(fillsFrame({ height: 2, width: 3 })).toBe(true);
  expect(fillsFrame({ height: 3, width: 4 })).toBe(true);
  expect(fillsFrame({ height: 1, width: 1 })).toBe(false);
  expect(fillsFrame({ height: 4, width: 3 })).toBe(false);
  expect(fillsFrame({ height: 1, width: 3 })).toBe(false);
});

test('shows a photo turned on its side by the camera upright, whole and on a mat', async () => {
  // Orientation 6 is a portrait, stored lying down.
  const portrait = await photo(120, 80).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const picture = await generateFramePicture(portrait);

  expect(await sharp(picture).metadata()).toMatchObject({
    format: 'jpeg',
    height: FRAME_HEIGHT,
    width: FRAME_WIDTH,
  });
  const [matRed = 0] = await colorAt(picture, 200, FRAME_HEIGHT / 2);
  const [photoRed = 255] = await colorAt(picture, FRAME_WIDTH / 2, FRAME_HEIGHT / 2);
  expect(matRed).toBeGreaterThan(220);
  expect(photoRed).toBeLessThan(60);
});
