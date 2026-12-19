import { openWindow } from '#photos/worker/__tests__/window';
import { WorkerBackend } from '#photos/worker/messages/backend';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import { thumbnailCache, thumbnailFile } from '@prism/media';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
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

/** A HEIF photo, `width` by `height`, compressed as AV1 since sharp's build cannot write HEVC. */
async function heif(file: string, width: number, height: number) {
  await sharp({ create: { background: '#4678ab', channels: 3, height, width } })
    .heif({ compression: 'av1' })
    .toFile(file);
}

test.runIf(process.platform === 'darwin')(
  "a HEIF photo's thumbnail is the full-size JPEG the viewer shows, shrunk",
  async () => {
    const root = await fixture();
    await heif(path.join(root, 'photo.HEIC'), 800, 400);
    const library = await openLibrary(root);
    // The system's thumbnailer, which videos' still images come from, is left alone.
    const stillImage = vi.fn();
    const cache = path.join(root, 'cache');
    const { thumbnail } = openWindow(library, cache, stillImage);
    const result = await thumbnail('photo.HEIC');
    expect(result).toMatchObject({ status: 'ready' });
    const key = path.basename(result.status === 'ready' ? result.url : '', '.webp');
    const file = thumbnailFile(cache, key);
    await expect(sharp(file).metadata()).resolves.toMatchObject({ height: 192, width: 384 });
    expect(stillImage).not.toHaveBeenCalled();
  },
);

test('a HEIF photo the system cannot read gets no thumbnail', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'photo.heic'), 'not a photo');
  const library = await openLibrary(root);
  const { thumbnail } = openWindow(library, path.join(root, 'cache'));
  await expect(thumbnail('photo.heic')).resolves.toMatchObject({
    status: 'failed',
  });
});

test.skipIf(process.platform === 'darwin' || process.platform === 'win32')(
  'elsewhere, a HEIF photo gets no thumbnail',
  async () => {
    const root = await fixture();
    await heif(path.join(root, 'photo.heic'), 800, 400);
    const library = await openLibrary(root);
    const { thumbnail } = openWindow(library, path.join(root, 'cache'));
    await expect(thumbnail('photo.heic')).resolves.toEqual({
      message: 'HEIC photos can be shown on macOS and Windows only.',
      status: 'failed',
    });
  },
);

test.runIf(process.platform === 'darwin')(
  'a HEIF photo opens as a full-size JPEG the system converted, kept in memory',
  async () => {
    const root = await fixture();
    const file = path.join(root, 'photo.heic');
    await heif(file, 800, 400);
    const library = await openLibrary(root);
    const backend = new WorkerBackend({
      cache: thumbnailCache(path.join(root, 'cache')),
      library,
      views: new LibraryViews(library),
    });
    const converted = await backend.convertedOriginal('photo.heic');
    expect(converted.type).toBe('image/jpeg');
    expect(await sharp(converted.data).metadata()).toMatchObject({
      format: 'jpeg',
      height: 400,
      width: 800,
    });
    // Converted once, and not written to the cache, where it would crowd out thumbnails.
    await expect(backend.convertedOriginal('photo.heic')).resolves.toBe(converted);
    await expect(readdir(path.join(root, 'cache')).catch(() => [])).resolves.toEqual([]);
    // A changed photo is converted again.
    await heif(file, 300, 600);
    const changed = await backend.convertedOriginal('photo.heic');
    await expect(sharp(changed.data).metadata()).resolves.toMatchObject({
      height: 600,
      width: 300,
    });
  },
);
