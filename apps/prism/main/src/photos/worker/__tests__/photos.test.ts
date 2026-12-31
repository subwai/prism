import { openWindow } from '#photos/worker/__tests__/window';
import { PhotoLibrary } from '@prism/library';
import { type generateThumbnail, storeThumbnailBytes } from '@prism/media';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

const DUMMY_THUMB = Buffer.from('fake-webp-thumb');
let cachedStillImage: Buffer | null = null;

async function sampleJpeg(): Promise<Buffer> {
  cachedStillImage ??= await sharp({
    create: { background: '#000', channels: 3, height: 8, width: 8 },
  })
    .jpeg()
    .toBuffer();
  return cachedStillImage;
}

const fakeGenerateThumbnail: typeof generateThumbnail = async (cache, options) => {
  const bytes = options.stillImage
    ? await options.stillImage(options.source.file, { height: 384, width: 384 }, options.signal)
    : DUMMY_THUMB;
  await storeThumbnailBytes(cache, options.key, bytes);
};

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-api-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function openLibrary(root: string) {
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  return library;
}

test('a thumbnail on show is made once, and shown again is found cached, telling nothing', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'photo.png'), 'image-bytes');
  const library = await openLibrary(root);
  await library.readFolder('.');
  const generateThumbnail = vi.fn(fakeGenerateThumbnail);
  const { show, thumbnail, nextThumbnailResult } = openWindow(
    library,
    path.join(root, 'cache'),
    undefined,
    { generateThumbnail },
  );
  await expect(thumbnail('photo.png')).resolves.toMatchObject({ status: 'ready' });
  const again = vi.fn();
  nextThumbnailResult('photo.png').then(again, again);
  await show([]);
  await show(['photo.png']);
  await setImmediate();
  expect(again).not.toHaveBeenCalled();
  expect(generateThumbnail).toHaveBeenCalledOnce();
});

test('a cached thumbnail is found by its entry, without making one that is not', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'photo.png'), 'image-bytes');
  const library = await openLibrary(root);
  const generateThumbnail = vi.fn(fakeGenerateThumbnail);
  const { backend, thumbnail } = openWindow(library, path.join(root, 'cache'), undefined, {
    generateThumbnail,
  });
  await expect(backend.cachedThumbnail('photo.png')).resolves.toBeNull();
  expect(generateThumbnail).not.toHaveBeenCalled();
  const made = await thumbnail('photo.png');
  const key = await backend.cachedThumbnail('photo.png');
  expect(made).toMatchObject({ status: 'ready', url: `media://thumbnail/${key}.webp` });
});

test('the system renders still images of the videos it can read, and the window stores the rest', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'clip.mp4'), 'video');
  await writeFile(path.join(root, 'clip.webm'), 'video');
  const library = await openLibrary(root);
  const jpegBytes = await sampleJpeg();
  const stillImage = vi.fn(() => Promise.resolve(jpegBytes));
  const { backend, thumbnail: request } = openWindow(
    library,
    path.join(root, 'cache'),
    stillImage,
    { generateThumbnail: fakeGenerateThumbnail },
  );

  await expect(request('clip.mp4')).resolves.toMatchObject({ status: 'ready' });
  expect(stillImage).toHaveBeenCalledOnce();
  expect(stillImage).toHaveBeenCalledWith(
    path.join(await realpath(root), 'clip.mp4'),
    { height: 384, width: 384 },
    expect.anything(),
  );

  await expect(request('clip.webm')).resolves.toEqual({ status: 'still-image-needed' });
  const stored = await backend.storeThumbnail({
    entryId: 'clip.webm',
    image: jpegBytes,
  });
  expect(stored.status).toBe('ready');
  const key = await backend.cachedThumbnail('clip.webm');
  expect(stored).toMatchObject({ status: 'ready', url: `media://thumbnail/${key}.webp` });
  expect(stillImage).toHaveBeenCalledOnce();
  await expect(
    backend.storeThumbnail({ entryId: 'clip.webm', image: 'not bytes' as never }),
  ).rejects.toThrow(/Invalid/u);
});

test('without a system thumbnailer, the window takes every video still image', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'clip.mp4'), 'video');
  const library = await openLibrary(root);
  const { thumbnail } = openWindow(library, path.join(root, 'cache'), undefined, {
    generateThumbnail: fakeGenerateThumbnail,
  });
  await expect(thumbnail('clip.mp4')).resolves.toEqual({
    status: 'still-image-needed',
  });
});
