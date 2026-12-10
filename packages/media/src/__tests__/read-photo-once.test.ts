import { readExif } from '#exif';
import { readPhotoOnce } from '#read-photo-once';
import { thumbnailCache, thumbnailFile } from '#thumbnails/cache';
import { generateThumbnail } from '#thumbnails/generate-thumbnail';
import { thumbnailKey } from '#thumbnails/thumbnail-key';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

const require = createRequire(import.meta.url);

async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'read-photo-once-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test('matches readExif and generateThumbnail byte-for-byte from a single photo read', async () => {
  const dir = await tempDirectory();
  const file = path.join(dir, 'tagged.jpg');
  const countedAt = '2026-12-05T14:03:00Z';
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:site="https://github.com/subwai/prism/ns/site/1.0/"><xmp:Rating>4</xmp:Rating><dc:subject><rdf:Bag><rdf:li>ocean</rdf:li><rdf:li>summer</rdf:li></rdf:Bag></dc:subject><site:LikeCount>12</site:LikeCount><site:CountedAt>${countedAt}</site:CountedAt></rdf:Description></rdf:RDF></x:xmpmeta>`;

  await writeFile(
    file,
    await sharp({ create: { background: '#3a7ca5', channels: 3, height: 600, width: 800 } })
      .jpeg({ quality: 90 })
      .withExif({ IFD0: { Make: 'Canon', Model: 'Canon EOS R5' } })
      .withXmp(xmp)
      .toBuffer(),
  );

  const { signal } = new AbortController();
  const cache = thumbnailCache(path.join(dir, 'cache'));
  const source = { file, info: await stat(file) };
  const key = thumbnailKey(source, false);
  await generateThumbnail(cache, { key, signal, source });
  const expectedThumbnail = new Uint8Array(await readFile(thumbnailFile(cache.directory, key)));
  const expectedExif = await readExif(file);

  const result = await readPhotoOnce(file, { signal });

  expect(result.exif).toEqual(expectedExif);
  expect(result.exif).toEqual({
    camera: 'Canon EOS R5',
    rating: 4,
    siteCounts: { countedMs: Date.parse(countedAt), likeCount: 12 },
    tags: ['ocean', 'summer'],
  });
  expect(result.thumbnail).toEqual(expectedThumbnail);
  expect(result.preview).toBeUndefined();
});

test('produces thumbnail and screen-sized preview together from the same read without calling stillImage for JPEG', async () => {
  const landscape = require.resolve('@prism/test-media/landscape.jpg');
  const stillImage = vi.fn(() => Promise.reject(new Error('stillImage must not run for JPEG')));
  const result = await readPhotoOnce(landscape, {
    preview: { maxEdge: 640 },
    signal: new AbortController().signal,
    stillImage,
  });

  expect(stillImage).not.toHaveBeenCalled();
  expect(await sharp(result.thumbnail).metadata()).toMatchObject({ format: 'webp' });
  expect(result.preview).toBeDefined();
  expect(result.preview?.type).toBe('image/webp');
  expect(Math.max(result.preview?.width ?? 0, result.preview?.height ?? 0)).toBeLessThanOrEqual(
    640,
  );
});

test('supports stillImage fallback for formats Sharp cannot decode directly and respects decodeSlot', async () => {
  const dir = await tempDirectory();
  const file = path.join(dir, 'sample.heic');
  // Put minimal non-image bytes in `.heic` so Sharp cannot decode it directly; stillImage supplies
  // the converted JPEG just like `heifThumbnail` does on macOS/Windows.
  await writeFile(file, Buffer.from('fake-heic-payload'));
  const fallbackJpeg = await sharp({
    create: { background: '#5cb85c', channels: 3, height: 500, width: 700 },
  })
    .jpeg()
    .toBuffer();

  const steps: string[] = [];
  const result = await readPhotoOnce(file, {
    decodeSlot: async (decode) => {
      steps.push('slot');
      const value = await decode();
      steps.push('done');
      return value;
    },
    preview: { maxEdge: 400 },
    signal: new AbortController().signal,
    stillImage: (_source, size) => {
      steps.push(`still:${size.width}x${size.height}`);
      return Promise.resolve(new Uint8Array(fallbackJpeg));
    },
  });

  expect(steps).toEqual(['slot', 'still:400x400', 'done']);
  expect(result.exif).toEqual({});
  expect(await sharp(result.thumbnail).metadata()).toMatchObject({
    format: 'webp',
    height: 274,
    width: 384,
  });
  expect(result.preview).toMatchObject({ height: 286, type: 'image/webp', width: 400 });
});

test('rejects videos and aborted signals immediately', async () => {
  const video = require.resolve('@prism/test-media/clip.mp4');
  await expect(readPhotoOnce(video, { signal: new AbortController().signal })).rejects.toThrow(
    /only supports photo files/u,
  );

  const landscape = require.resolve('@prism/test-media/landscape.jpg');
  const controller = new AbortController();
  controller.abort();
  await expect(readPhotoOnce(landscape, { signal: controller.signal })).rejects.toThrow(/abort/iu);
});
