import { ratingFrom, readXmpOfPhoto } from '#ratings';
import { ExifTool } from 'exiftool-vendored';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test, vi } from 'vitest';

test('ratings are whole numbers of stars from one to five', () => {
  expect(ratingFrom(3)).toBe(3);
  expect(ratingFrom('5')).toBe(5);
  // XMP's 0 is no rating, -1 rejected; Windows' percentages are not stars either.
  expect([0, -1, 75, 2.5, null].map((value) => ratingFrom(value))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

test.each(['gif', 'webp'] as const)(
  'a %s photo with no XMP is found to have none without ExifTool',
  async (format) => {
    const folder = await mkdtemp(path.join(tmpdir(), 'photo-ratings-'));
    onTestFinished(() => rm(folder, { force: true, recursive: true }));
    const file = path.join(folder, `photo.${format}`);
    const image = sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } });
    await image.toFormat(format).toFile(file);
    const readWithExifTool = vi.spyOn(ExifTool.prototype, 'readRaw');
    onTestFinished(() => readWithExifTool.mockRestore());
    const { rating } = await readXmpOfPhoto(file);
    expect(rating).toBeUndefined();
    expect(readWithExifTool).not.toHaveBeenCalled();
  },
);
