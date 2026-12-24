import { hasThumbnail, thumbnailCache, thumbnailFile } from '#thumbnails/cache';
import { type DecodeSlot, generateThumbnail } from '#thumbnails/generate-thumbnail';
import { thumbnailKey } from '#thumbnails/thumbnail-key';
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-thumbnails-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function image(file: string, width = 480, height = 360) {
  await sharp({ create: { background: '#4678ab', channels: 3, height, width } })
    .jpeg()
    .toFile(file);
}

async function source(file: string) {
  return { file, info: await stat(file) };
}

test('thumbnail cache bounds dimensions, preserves small images, and versions changed sources', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.png');
  const directory = path.join(root, 'cache');
  const cache = thumbnailCache(directory);
  const { signal } = new AbortController();
  await image(file);
  const key = thumbnailKey(await source(file), false);
  await expect(hasThumbnail(cache, key)).resolves.toBe(false);
  await generateThumbnail(cache, { key, signal, source: await source(file) });
  await expect(hasThumbnail(cache, key)).resolves.toBe(true);
  const same = await source(file);
  expect(thumbnailKey(same, false)).toBe(key);
  expect(thumbnailKey(same, true)).not.toBe(key);
  expect(await sharp(thumbnailFile(directory, key)).metadata()).toMatchObject({
    height: 288,
    width: 384,
  });
  await image(file, 80, 60);
  const changed = thumbnailKey(await source(file), false);
  expect(changed).not.toBe(key);
  await generateThumbnail(cache, { key: changed, signal, source: await source(file) });
  expect(await sharp(thumbnailFile(directory, changed)).metadata()).toMatchObject({
    height: 60,
    width: 80,
  });
  expect((await readdir(directory)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

test('a renamed photo keeps its cached thumbnail', async () => {
  const root = await fixture();
  const before = path.join(root, 'before.png');
  const after = path.join(root, 'after.png');
  await writeFile(before, 'photo-bytes');
  const key = thumbnailKey(await source(before), false);
  await rename(before, after);
  const renamed = await source(after);
  expect(thumbnailKey(renamed, false)).toBe(key);
});

test('a photo keeps its cached thumbnail when its volume mounts again under a new number', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.png');
  await writeFile(file, 'photo-bytes');
  const mounted = await source(file);
  const remounted = { ...mounted, info: Object.assign(Object.create(mounted.info), { dev: 999 }) };
  expect(thumbnailKey(remounted, false)).toBe(thumbnailKey(mounted, false));
});

test('a thumbnail is in Display P3, so a wide-gamut photo keeps its colours', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.jpg');
  const cache = thumbnailCache(path.join(root, 'cache'));
  await sharp({ create: { background: '#ff0000', channels: 3, height: 60, width: 80 } })
    .withIccProfile('p3')
    .jpeg()
    .toFile(file);
  const key = thumbnailKey(await source(file), false);
  await generateThumbnail(cache, {
    key,
    signal: new AbortController().signal,
    source: await source(file),
  });
  const { icc } = await sharp(thumbnailFile(cache.directory, key)).metadata();
  const p3 = await sharp(file).withIccProfile('p3').webp().toBuffer();
  expect(icc).toEqual((await sharp(p3).metadata()).icc);
});

test('a photo cut short still has a thumbnail of what can be read', async () => {
  const root = await fixture();
  const whole = path.join(root, 'whole.jpg');
  const file = path.join(root, 'cut.jpg');
  const cache = thumbnailCache(path.join(root, 'cache'));
  await sharp({ create: { background: '#4678ab', channels: 3, height: 120, width: 160 } })
    .jpeg()
    .toFile(whole);
  const bytes = await readFile(whole);
  await writeFile(file, bytes.subarray(0, Math.floor(bytes.length * 0.9)));
  const key = thumbnailKey(await source(file), false);
  await generateThumbnail(cache, {
    key,
    signal: new AbortController().signal,
    source: await source(file),
  });
  await expect(hasThumbnail(cache, key)).resolves.toBe(true);
});

test('a photo is decoded in its decode slot, and a still image read in one too', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.png');
  const cache = thumbnailCache(path.join(root, 'cache'));
  const { signal } = new AbortController();
  await image(file, 80, 60);
  const steps: string[] = [];
  const decodeSlot: DecodeSlot = async (decode) => {
    steps.push('slot');
    const made = await decode();
    steps.push('decoded');
    return made;
  };
  const key = thumbnailKey(await source(file), false);
  await generateThumbnail(cache, { decodeSlot, key, signal, source: await source(file) });
  await expect(hasThumbnail(cache, key)).resolves.toBe(true);
  const stillImage = thumbnailKey(await source(file), true);
  await generateThumbnail(cache, {
    decodeSlot,
    key: stillImage,
    signal,
    source: await source(file),
    stillImage: (photo) => {
      steps.push('still image');
      return readFile(photo);
    },
  });
  await expect(hasThumbnail(cache, stillImage)).resolves.toBe(true);
  expect(steps).toEqual(['slot', 'decoded', 'slot', 'still image', 'decoded']);
});
