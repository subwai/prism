import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import { ratingFrom, writeRating } from '#ratings';
import { TagsError, writeFileTags } from '@prism/file-tags';
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

async function folder() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-ratings-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function photo(name: string) {
  const file = path.join(await folder(), name);
  const image = sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } });
  await image.toFormat(path.extname(name).slice(1) as 'jpeg').toFile(file);
  return file;
}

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

test.each(['jpeg', 'png', 'tiff', 'webp', 'avif', 'gif'])(
  'a rating written into a %s photo is read back with its details, and taken away again',
  async (format) => {
    const file = await photo(`photo.${format}`);
    const before = await stat(file);
    await writeRating(file, 4);
    expect((await readExif(file)).rating).toBe(4);
    // Rewritten in place, so it keeps its place on disk.
    expect((await stat(file)).ino).toBe(before.ino);
    await writeRating(file, null);
    expect((await readExif(file)).rating).toBeUndefined();
  },
);

test.each([
  ['MP4', 'clip.mp4', require.resolve('@prism/test-media/clip.mp4')],
  ['WebM', 'clip.webm', require.resolve('@prism/test-media/clip.webm')],
])(
  'a rating written into a %s video is read back as its details, and taken away again',
  async (_format, name, fixture) => {
    const file = path.join(await folder(), name);
    await copyFile(fixture, file);
    const before = await stat(file);
    await writeRating(file, 3);
    await expect(readExif(file)).resolves.toEqual({ rating: 3 });
    expect((await stat(file)).ino).toBe(before.ino);
    await writeRating(file, null);
    await expect(readExif(file)).resolves.toEqual({});
  },
);

test('a video that isn’t laid out as its format says has no details, and is refused a rating', async () => {
  const file = path.join(await folder(), 'broken.mp4');
  await writeFile(file, 'not a video');
  await expect(readExif(file)).resolves.toEqual({});
  await expect(writeRating(file, 3)).rejects.toThrow(TagsError);
});

test('ExifTool reads the site counts file-tags writes into an MP4 video', async () => {
  const file = path.join(await folder(), 'clip.mp4');
  await copyFile(require.resolve('@prism/test-media/clip.mp4'), file);
  await writeFileTags(file, {
    siteCounts: {
      approvalPercent: 87.5,
      countedAt: new Date('2026-12-05T14:03:00Z'),
      dislikeCount: 12,
      likeCount: 340,
      viewCount: 51_000,
    },
  });
  const tags = await ratingsExifTool().readRaw(file, { readArgs: ['-XMP-prismSite:all'] });
  expect(tags).toMatchObject({
    ApprovalPercent: 87.5,
    CountedAt: '2026:12:05 14:03:00Z',
    DislikeCount: 12,
    LikeCount: 340,
    ViewCount: 51_000,
  });
});
