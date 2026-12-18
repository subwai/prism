import { generatePreview, generatePreviewFromBuffer, PREVIEW_MAX_EDGE } from '#previews';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

const require = createRequire(import.meta.url);

async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'screen-previews-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test('downscales large photos to 2560 px long edge in Display P3 WebP without upscaling small photos', async () => {
  const dir = await tempDirectory();
  const large = path.join(dir, 'large.jpg');
  // Exceeds PREVIEW_MAX_EDGE (2560) along the long edge while keeping pixel count small so WebP
  // encoding stays fast on busy CI runners.
  await sharp({ create: { background: '#2d6ea3', channels: 3, height: 150, width: 3000 } })
    .jpeg({ quality: 85 })
    .toFile(large);

  const preview = await generatePreview(large, { signal: new AbortController().signal });
  expect(preview.type).toBe('image/webp');
  expect(preview.width).toBe(PREVIEW_MAX_EDGE);
  expect(preview.height).toBe(128);
  const metadata = await sharp(preview.data).metadata();
  expect(metadata).toMatchObject({ format: 'webp', height: 128, width: PREVIEW_MAX_EDGE });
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

test('respects AbortSignal and decodeSlot, skips stillImage for JPEG, and falls back when Sharp cannot decode', async () => {
  const landscape = require.resolve('@prism/test-media/landscape.jpg');
  const aborted = new AbortController();
  aborted.abort();
  await expect(generatePreview(landscape, { signal: aborted.signal })).rejects.toThrow(/abort/iu);

  // Normal JPEG decodes directly from the buffer without invoking stillImage.
  const unusedStillImage = vi.fn(() => Promise.reject(new Error('should not run for JPEG')));
  const directSteps: string[] = [];
  const directPreview = await generatePreview(landscape, {
    decodeSlot: async (decode) => {
      directSteps.push('enter');
      const result = await decode();
      directSteps.push('leave');
      return result;
    },
    maxEdge: 200,
    signal: new AbortController().signal,
    stillImage: unusedStillImage,
  });

  expect(unusedStillImage).not.toHaveBeenCalled();
  expect(directSteps).toEqual(['enter', 'leave']);
  expect(Math.max(directPreview.width, directPreview.height)).toBeLessThanOrEqual(200);

  // Undecodable bytes fall back to stillImage inside the decodeSlot.
  const dir = await tempDirectory();
  const fakeHeic = path.join(dir, 'sample.heic');
  await writeFile(fakeHeic, Buffer.from('not-decodable-by-sharp'));
  const fallbackJpeg = await sharp({
    create: { background: '#5cb85c', channels: 3, height: 300, width: 400 },
  })
    .jpeg()
    .toBuffer();

  const fallbackSteps: string[] = [];
  const fallbackPreview = await generatePreview(fakeHeic, {
    decodeSlot: async (decode) => {
      fallbackSteps.push('enter');
      const result = await decode();
      fallbackSteps.push('leave');
      return result;
    },
    maxEdge: 200,
    signal: new AbortController().signal,
    stillImage: (_source, size) => {
      fallbackSteps.push(`still:${size.width}x${size.height}`);
      return Promise.resolve(new Uint8Array(fallbackJpeg));
    },
  });

  expect(fallbackSteps).toEqual(['enter', 'still:200x200', 'leave']);
  expect(fallbackPreview).toMatchObject({ height: 150, type: 'image/webp', width: 200 });
});
