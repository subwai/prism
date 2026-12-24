import { openWindow } from '#photos/worker/__tests__/window';
import { WorkerBackend } from '#photos/worker/messages/backend';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import {
  conversions,
  type ConvertedPhoto,
  type generateThumbnail,
  heifThumbnail,
  storeThumbnailBytes,
  thumbnailCache,
} from '@prism/media';
import { mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-heif-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function openLibrary(root: string) {
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  return library;
}

test('a HEIF photo thumbnail uses the HEIF reader and skips the video still-image reader', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'photo.HEIC'), 'fake-heif');
  const library = await openLibrary(root);
  // The system's thumbnailer, which videos' still images come from, is left alone.
  const stillImage = vi.fn();
  const generate = vi.fn<typeof generateThumbnail>(async (cache, options) => {
    expect(options.stillImage).toBe(heifThumbnail);
    await storeThumbnailBytes(cache, options.key, Buffer.from('fake-webp-thumb'));
  });
  const { thumbnail } = openWindow(library, path.join(root, 'cache'), stillImage, {
    generateThumbnail: generate,
  });
  await expect(thumbnail('photo.HEIC')).resolves.toMatchObject({ status: 'ready' });
  expect(generate).toHaveBeenCalledOnce();
  expect(stillImage).not.toHaveBeenCalled();
});

test('a HEIF photo the converter cannot read gets no thumbnail', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'photo.heic'), 'not a photo');
  const library = await openLibrary(root);
  const { thumbnail } = openWindow(library, path.join(root, 'cache'), undefined, {
    generateThumbnail: () => Promise.reject(new Error('Invalid HEIF image')),
  });
  await expect(thumbnail('photo.heic')).resolves.toMatchObject({
    status: 'failed',
  });
});

test('a HEIF photo opens as a converted JPEG kept in memory, and converts again when its mtime changes', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.heic');
  await writeFile(file, 'heif-v1');
  const library = await openLibrary(root);
  let calls = 0;
  const fakeConversions = conversions((key) => {
    calls += 1;
    const photo: ConvertedPhoto = {
      data: Buffer.from(`converted-${calls}`),
      type: 'image/jpeg',
    };
    fakeConversions.photos.set(key, photo);
    return Promise.resolve(photo);
  });
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    conversions: fakeConversions,
    library,
    views: new LibraryViews(library),
  });

  const converted = await backend.convertedOriginal('photo.heic');
  expect(converted.type).toBe('image/jpeg');
  expect(Buffer.from(converted.data).toString()).toBe('converted-1');
  // Converted once, and not written to the cache, where it would crowd out thumbnails.
  await expect(backend.convertedOriginal('photo.heic')).resolves.toBe(converted);
  expect(calls).toBe(1);
  await expect(readdir(path.join(root, 'cache')).catch(() => [])).resolves.toEqual([]);

  // A changed mtime invalidates the in-memory entry and converts again.
  const later = new Date(Date.now() + 10_000);
  await utimes(file, later, later);
  const changed = await backend.convertedOriginal('photo.heic');
  expect(calls).toBe(2);
  expect(Buffer.from(changed.data).toString()).toBe('converted-2');
});
