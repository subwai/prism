import { generatePreview, generatePreviewFromBuffer, PREVIEW_MAX_EDGE } from '#previews';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

const require = createRequire(import.meta.url);

async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'screen-previews-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test('downscales large photos to 2560 px long edge in Display P3 WebP without upscaling small photos', async () => {
  const dir = await tempDirectory();
  const large = path.join(dir, 'large.jpg');
  await sharp({ create: { background: '#2d6ea3', channels: 3, height: 3000, width: 4000 } })
    .jpeg({ quality: 85 })
    .toFile(large);

  const preview = await generatePreview(large, { signal: new AbortController().signal });
  expect(preview.type).toBe('image/webp');
  expect(preview.width).toBe(PREVIEW_MAX_EDGE);
  expect(preview.height).toBe(1920);
  const metadata = await sharp(preview.data).metadata();
  expect(metadata).toMatchObject({ format: 'webp', height: 1920, width: PREVIEW_MAX_EDGE });
  expect(metadata.icc).toBeDefined();

  // Small photo must not be enlarged.
  const smallPath = require.resolve('@prism/test-media/small.jpg');
  const smallOriginal = await sharp(smallPath).metadata();
  const smallPreview = await generatePreview(smallPath, { signal: new AbortController().signal });
  expect(smallPreview.width).toBe(smallOriginal.width);
  expect(smallPreview.height).toBe(smallOriginal.height);
});

test('applies EXIF orientation and supports JPEG output and buffer encoding', async () => {
  const dir = await tempDirectory();
  const rotated = path.join(dir, 'rotated.jpg');
  const buffer = await sharp({
    create: { background: '#d9534f', channels: 3, height: 400, width: 600 },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  await writeFile(rotated, buffer);

  const jpegPreview = await generatePreview(rotated, {
    format: 'jpeg',
    maxEdge: 500,
    quality: 80,
    signal: new AbortController().signal,
  });

  // Orientation 6 rotates 600x400 by 90 degrees -> 400x600, then capped at 500 -> 333x500.
  expect(jpegPreview.type).toBe('image/jpeg');
  expect(jpegPreview.width).toBe(333);
  expect(jpegPreview.height).toBe(500);
  expect(await sharp(jpegPreview.data).metadata()).toMatchObject({
    format: 'jpeg',
    height: 500,
    width: 333,
  });

  const fromBuffer = await generatePreviewFromBuffer(buffer, {
    format: 'jpeg',
    maxEdge: 500,
    quality: 80,
  });
  expect(fromBuffer).toEqual(jpegPreview);
});

test('respects AbortSignal, decodeSlot, and stillImage fallback', async () => {
  const landscape = require.resolve('@prism/test-media/landscape.jpg');
  const aborted = new AbortController();
  aborted.abort();
  await expect(generatePreview(landscape, { signal: aborted.signal })).rejects.toThrow(/abort/iu);

  const steps: string[] = [];
  const preview = await generatePreview(landscape, {
    decodeSlot: async (decode) => {
      steps.push('enter');
      const result = await decode();
      steps.push('leave');
      return result;
    },
    maxEdge: 200,
    signal: new AbortController().signal,
    stillImage: (source) => {
      steps.push('still');
      return readFile(source);
    },
  });

  expect(steps).toEqual(['enter', 'still', 'leave']);
  expect(Math.max(preview.width, preview.height)).toBeLessThanOrEqual(200);
});
