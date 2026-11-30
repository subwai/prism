import { listedIn } from '#photos/worker/__tests__/launches';
import { openWindow } from '#photos/worker/__tests__/window';
import { PhotoLibrary } from '#photos/worker/library/library';
import { Catalog, type CatalogWrite } from '@prism/catalog';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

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

/** The folder's own entries, once read, which must all have been. */
async function list(library: PhotoLibrary, directoryId: string) {
  expect((await library.readFolder(directoryId)).errors).toEqual([]);
  return await listedIn(library, directoryId);
}

async function image(file: string, width = 800, height = 600) {
  await sharp({ create: { background: '#4678ab', channels: 3, height, width } })
    .png()
    .toFile(file);
}

test('a folder lists each entry once with its metadata, folders first, without symlinks', async () => {
  const root = await fixture();
  await Promise.all(
    Array.from({ length: 300 }, (_entry, index) => writeFile(path.join(root, `${index}.jpg`), '')),
  );
  await mkdir(path.join(root, 'b folder'));
  await symlink(root, path.join(root, 'loop'), 'dir');
  const library = await openLibrary(root);
  const entries = await list(library, '.');
  expect(entries).toHaveLength(301);
  expect(entries[0]).toMatchObject({ id: 'b folder', kind: 'directory' });
  expect(entries.slice(1, 4).map((entry) => entry.id)).toEqual(['0.jpg', '1.jpg', '2.jpg']);
  expect(entries.slice(1).every((entry) => entry.kind === 'image' && entry.metadata)).toBe(true);
});

test('a folder is read once a session, until it changes or the window refreshes', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'first.jpg'), '');
  const library = await openLibrary(root);
  expect(await list(library, '.')).toHaveLength(1);
  await writeFile(path.join(root, 'second.jpg'), '');
  expect(await list(library, '.')).toHaveLength(1);
  library.forget(['.']);
  expect(await list(library, '.')).toHaveLength(2);
});

test('a folder whose rows did not reach the catalog is read again', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'first.jpg'), '');
  let failing = true;
  const files = { index: ':memory:', ratings: ':memory:' };
  const library = PhotoLibrary.open(await realpath(root), {
    connect: (opened, at) => {
      const catalog = Catalog.inProcess(opened, at);
      const listeners = new Set<(writes: CatalogWrite[]) => void>();
      const write = catalog.write.bind(catalog);
      vi.spyOn(catalog, 'onWriteFailed').mockImplementation((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      });
      vi.spyOn(catalog, 'write').mockImplementation((change) => {
        if (!failing) {
          return write(change);
        }
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener([change]);
          }
        });
        return 0;
      });
      return catalog;
    },
    files,
  });
  onTestFinished(() => library.close());
  expect(await list(library, '.')).toHaveLength(0);
  failing = false;
  expect(await list(library, '.')).toHaveLength(1);
});

test('a folder that cannot be read lists nothing, and says why', async () => {
  const root = await fixture();
  const library = await openLibrary(root);
  await expect(library.readFolder('missing')).resolves.toMatchObject({
    errors: [expect.objectContaining({ entryId: 'missing' })],
  });
  const missing = await library.folderState('missing');
  expect(missing.error).toMatch(/ENOENT/u);
  expect(missing.missing).toBe(true);
  await expect(library.readFolder('../outside')).resolves.toMatchObject({
    errors: [expect.objectContaining({ message: expect.stringMatching(/outside/u) })],
  });
  await expect(library.folderState('../outside')).rejects.toThrow(
    'Expected an entry inside the library.',
  );
});

test('filesystem access rejects traversal and symlinks outside the selected root', async () => {
  const root = await fixture();
  const outside = await fixture();
  await image(path.join(outside, 'private.png'));
  await symlink(outside, path.join(root, 'outside'), 'dir');
  const library = await openLibrary(root);
  await expect(library.resolve('../escape')).rejects.toThrow(/outside/u);
  await expect(library.original(path.join('outside', 'private.png'))).rejects.toThrow(/outside/u);
  await expect(library.resolve(path.join(outside, 'private.png'))).rejects.toThrow(/outside/u);
});

test('a thumbnail on show is made once, and shown again is found cached, telling nothing', async () => {
  const root = await fixture();
  await image(path.join(root, 'photo.png'));
  const library = await openLibrary(root);
  await library.readFolder('.');
  const { show, thumbnail, nextThumbnailResult } = openWindow(library, path.join(root, 'cache'));
  const decode = vi.spyOn(sharp.prototype, 'toFile');
  await expect(thumbnail('photo.png')).resolves.toMatchObject({ status: 'ready' });
  const again = vi.fn();
  nextThumbnailResult('photo.png').then(again, again);
  await show([]);
  await show(['photo.png']);
  await setImmediate();
  expect(again).not.toHaveBeenCalled();
  expect(decode).toHaveBeenCalledOnce();
  decode.mockRestore();
});

test('a cached thumbnail is found by its entry, without making one that is not', async () => {
  const root = await fixture();
  await image(path.join(root, 'photo.png'));
  const library = await openLibrary(root);
  const { backend, thumbnail } = openWindow(library, path.join(root, 'cache'));
  const decode = vi.spyOn(sharp.prototype, 'toFile');
  await expect(backend.cachedThumbnail('photo.png')).resolves.toBeNull();
  expect(decode).not.toHaveBeenCalled();
  decode.mockRestore();
  const made = await thumbnail('photo.png');
  const key = await backend.cachedThumbnail('photo.png');
  expect(made).toEqual({ status: 'ready', url: `media://thumbnail/${key}.webp` });
});

test('videos are listed, and open as originals', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'clip.MOV'), '');
  await writeFile(path.join(root, 'notes.txt'), '');
  const library = await openLibrary(root);
  const entries = await list(library, '.');
  expect(Object.fromEntries(entries.map((entry) => [entry.name, entry.kind]))).toEqual({
    'clip.MOV': 'video',
  });
  // Listed too, though no view shows it.
  await expect(library.listedEntry('notes.txt')).resolves.toMatchObject({ kind: 'file' });
  expect(await library.original('clip.MOV')).toBe(path.join(await realpath(root), 'clip.MOV'));
  await expect(library.original('notes.txt')).rejects.toThrow(/not a supported/u);
});

/** Stands in for the system's thumbnailer, or for a still image the window took. */
function stillImageOf(_source: string, { width, height }: { width: number; height: number }) {
  return sharp({ create: { background: '#000', channels: 3, height, width } })
    .jpeg()
    .toBuffer();
}

test('the system renders still images of the videos it can read, and the window stores the rest', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'clip.mp4'), 'video');
  await writeFile(path.join(root, 'clip.webm'), 'video');
  const library = await openLibrary(root);
  const stillImage = vi.fn(stillImageOf);
  const { backend, thumbnail: request } = openWindow(library, path.join(root, 'cache'), stillImage);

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
    image: await stillImageOf('', { height: 192, width: 384 }),
  });
  expect(stored.status).toBe('ready');
  const key = await backend.cachedThumbnail('clip.webm');
  expect(stored).toEqual({ status: 'ready', url: `media://thumbnail/${key}.webp` });
  expect(stillImage).toHaveBeenCalledOnce();
  await expect(
    backend.storeThumbnail({ entryId: 'clip.webm', image: 'not bytes' as never }),
  ).rejects.toThrow(/Invalid/u);
});

test('without a system thumbnailer, the window takes every video still image', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'clip.mp4'), 'video');
  const library = await openLibrary(root);
  const { thumbnail } = openWindow(library, path.join(root, 'cache'));
  await expect(thumbnail('clip.mp4')).resolves.toEqual({
    status: 'still-image-needed',
  });
});
