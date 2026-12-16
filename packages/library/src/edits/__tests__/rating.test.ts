import { statExactly } from '#disk/exact-stats';
import { rateEntry } from '#edits/rating';
import { renameEntry } from '#edits/rename';
import { PhotoLibrary } from '#library/library';
import {
  closeThumbnailCache,
  generateThumbnail,
  hasThumbnail,
  readExif,
  thumbnailCache,
  thumbnailCarrierOf,
  thumbnailKey,
} from '@prism/media';
import { emptyFilter, type ViewSpec } from '@prism/shared';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

const require = createRequire(import.meta.url);

async function listed() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-rating-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await mkdir(path.join(root, 'Trips'));
  await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .jpeg()
    .toFile(path.join(root, 'beach.jpg'));
  await copyFile(require.resolve('@prism/test-media/clip.mp4'), path.join(root, 'clip.mp4'));
  await copyFile(require.resolve('@prism/test-media/clip.webm'), path.join(root, 'clip.webm'));
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  await library.readFolder('.');
  const cache = thumbnailCache(path.join(root, '.thumbnails'));
  onTestFinished(() => closeThumbnailCache(cache));
  return { cache, library, root };
}

/** The IDs and ratings a view of the library's folder shows. */
async function ratings(library: PhotoLibrary, overrides: Partial<ViewSpec> = {}) {
  await library.catalog.committed();
  const viewId = randomUUID();
  const opened = await library.catalog.call('openView', viewId, {
    descending: false,
    directoryId: '.',
    filter: emptyFilter(),
    recursive: false,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
    ...overrides,
  });
  const version = (await library.catalog.call('refreshView', viewId)) ?? opened;
  const rows = await library.catalog.call('viewRows', viewId, version.version, 0, 10);
  await library.catalog.call('closeView', viewId);
  return Object.fromEntries((rows ?? []).map((row) => [row.id, row.rating]));
}

test('a photo is rated in its own file, keeping its thumbnail', async () => {
  const { cache, library, root } = await listed();
  const file = path.join(root, 'beach.jpg');
  const before = { file, info: await statExactly(file) };
  const { signal } = new AbortController();
  await generateThumbnail(cache, { key: thumbnailKey(before, false), signal, source: before });

  const entry = await rateEntry({
    carryThumbnail: thumbnailCarrierOf(cache),
    entryId: 'beach.jpg',
    library,
    stars: 4,
  });
  expect(entry).toMatchObject({ id: 'beach.jpg', rating: 4 });
  expect((await readExif(file)).rating).toBe(4);
  const after = thumbnailKey({ file, info: await statExactly(file) }, false);
  await expect(hasThumbnail(cache, after)).resolves.toBe(true);
  // The watcher's report of the rewrite has nothing left to say.
  await expect(library.describeChanges([{ id: 'beach.jpg', parentId: '.' }])).resolves.toEqual([]);
  expect(await ratings(library)).toMatchObject({ 'beach.jpg': 4 });

  expect(
    await rateEntry({
      carryThumbnail: thumbnailCarrierOf(cache),
      entryId: 'beach.jpg',
      library,
      stars: null,
    }),
  ).not.toHaveProperty('rating');
  expect((await readExif(file)).rating).toBeUndefined();
  // Rated first through a new file swapped in, then in place: nothing is left beside it.
  expect((await readdir(root)).filter((name) => name.startsWith('.prism-'))).toEqual([]);
});

test.skipIf(process.platform !== 'darwin')(
  'a photo rated through a new file keeps its creation date and Finder tags',
  async () => {
    const { cache, library, root } = await listed();
    const file = path.join(root, 'beach.jpg');
    const tags = 'com.apple.metadata:_kMDItemUserTags';
    execFileSync('xattr', ['-w', tags, 'Red', file]);
    // A modified time before the creation time moves the creation time back too.
    const longAgo = new Date('2019-05-01T10:00:00Z');
    await utimes(file, longAgo, longAgo);
    const { birthtimeMs, ino } = await stat(file);
    await rateEntry({
      carryThumbnail: thumbnailCarrierOf(cache),
      entryId: 'beach.jpg',
      library,
      stars: 4,
    });
    const after = await stat(file);
    // A new file, as the photo had no XMP to rate in place, but it looks the same.
    expect(after.ino).not.toBe(ino);
    expect(after.birthtimeMs).toBe(birthtimeMs);
    expect(execFileSync('xattr', ['-p', tags, file]).toString().trim()).toBe('Red');
  },
);

test('a video is rated in its own file, keeping its thumbnail', async () => {
  const { cache, library, root } = await listed();
  const file = path.join(root, 'clip.mp4');
  // A video's thumbnail is made from a still image of its opening frame.
  const before = { file, info: await statExactly(file) };
  const still = await sharp({ create: { background: 'blue', channels: 3, height: 8, width: 8 } })
    .png()
    .toBuffer();
  await generateThumbnail(cache, {
    key: thumbnailKey(before, true),
    signal: new AbortController().signal,
    source: before,
    stillImage: () => Promise.resolve(still),
  });

  const entry = await rateEntry({
    carryThumbnail: thumbnailCarrierOf(cache),
    entryId: 'clip.mp4',
    library,
    stars: 2,
  });
  expect(entry).toMatchObject({ id: 'clip.mp4', rating: 2 });
  expect((await readExif(file)).rating).toBe(2);
  const after = thumbnailKey({ file, info: await statExactly(file) }, true);
  await expect(hasThumbnail(cache, after)).resolves.toBe(true);
  await expect(library.describeChanges([{ id: 'clip.mp4', parentId: '.' }])).resolves.toEqual([]);
  expect(await ratings(library, { filter: { ...emptyFilter(), rating: ['max2'] } })).toEqual({
    'clip.mp4': 2,
  });
});

test('a WebM video is rated in its own file too', async () => {
  const { cache, library, root } = await listed();
  await expect(
    rateEntry({
      carryThumbnail: thumbnailCarrierOf(cache),
      entryId: 'clip.webm',
      library,
      stars: 4,
    }),
  ).resolves.toMatchObject({ rating: 4 });
  expect((await readExif(path.join(root, 'clip.webm'))).rating).toBe(4);
  expect(await ratings(library)).toMatchObject({ 'clip.webm': 4 });
});

test('a video whose file can’t keep a rating is refused one, as a photo would be', async () => {
  const { cache, library, root } = await listed();
  await writeFile(path.join(root, 'broken.mp4'), 'not a video');
  await library.readFolder('.');
  await expect(
    rateEntry({
      carryThumbnail: thumbnailCarrierOf(cache),
      entryId: 'broken.mp4',
      library,
      stars: 4,
    }),
  ).rejects.toThrow(/could not be rated/u);
  expect((await ratings(library))['broken.mp4']).toBeUndefined();
});

test('folders are rated in the ratings file, which a rename carries along', async () => {
  const { cache, library } = await listed();
  await rateEntry({
    carryThumbnail: thumbnailCarrierOf(cache),
    entryId: 'Trips',
    library,
    stars: 5,
  });
  expect(await ratings(library, { filter: { ...emptyFilter(), rating: ['min3'] } })).toEqual({
    Trips: 5,
  });

  await renameEntry(library, 'Trips', 'Travel');
  expect(await ratings(library)).toMatchObject({ Travel: 5 });
  await rateEntry({
    carryThumbnail: thumbnailCarrierOf(cache),
    entryId: 'Travel',
    library,
    stars: null,
  });
  expect(await ratings(library)).toMatchObject({ Travel: undefined });
});

test('only one to five stars, or none, rate an entry', async () => {
  const { cache, library } = await listed();
  expect(() =>
    rateEntry({
      carryThumbnail: thumbnailCarrierOf(cache),
      entryId: 'Trips',
      library,
      stars: 6 as never,
    }),
  ).toThrow(/one to five/u);
  await expect(
    rateEntry({ carryThumbnail: thumbnailCarrierOf(cache), entryId: '.', library, stars: 3 }),
  ).rejects.toThrow(/open folder/u);
});
