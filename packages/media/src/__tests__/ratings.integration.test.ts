import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import { convertHeif } from '#heif';
import {
  readXmpOfPhoto,
  rewritePhotoWithRating,
  writeNewPhotoWithRating,
  writeVideoRating,
} from '#ratings';
import { validationOf } from './photo-validation.ts';
import { folder, photo, ratingExifToolReads, ratingsRead } from './photos-to-rate.ts';
import {
  canTagPhoto,
  TagsError,
  writeFileTags,
  writeNewPhotoWithTags,
  writePhotoRating,
} from '@prism/file-tags';
import { appendFile, copyFile, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

/** The photo's pixels, by way of the system's decoder if Sharp can't read it. */
async function pixelsOf(file: string): Promise<Buffer> {
  const image = file.endsWith('.heic')
    ? await convertHeif(file, new AbortController().signal)
    : file;
  return sharp(image).raw().toBuffer();
}

test.each(['jpeg', 'png', 'tiff', 'webp', 'avif', 'gif'])(
  'a %s photo with no XMP to rate in place is left as it is, and rated in a new file instead',
  async (format) => {
    const file = await photo(`photo.${format}`);
    const before = await readFile(file);
    await expect(writePhotoRating(file, 4)).resolves.toMatchObject({ kind: 'not-in-place' });
    expect((await readFile(file)).equals(before)).toBe(true);
    await rewritePhotoWithRating(file, 4);
    await expect(ratingsRead(file)).resolves.toEqual({ details: 4, exifTool: 4 });
    await rewritePhotoWithRating(file, null);
    await expect(ratingsRead(file)).resolves.toEqual({ details: undefined, exifTool: undefined });
  },
);

// Windows' decoder of HEVC is an extra to install, so CI has it only on macOS and Linux.
const heic = process.platform === 'win32' ? [] : ['heic'];

// The formats `@prism/file-tags` writes itself. ExifTool checks each one's work.
test.each(['avif', 'gif', 'jpeg', 'png', 'tiff', 'webp', ...heic])(
  'the tags file-tags writes into a %s photo are what ExifTool and Prism read',
  async (format) => {
    const file = await photo(`photo.${format}`);
    expect(canTagPhoto(file)).toBe(true);
    const newFile = path.join(path.dirname(file), `new.${format}`);
    await writeNewPhotoWithTags({
      changes: {
        keywords: ['beach', 'Tom & Ann', '海辺'],
        rating: 4,
        siteCounts: { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 340 },
      },
      newFile,
      photo: file,
    });
    const read = await ratingsExifTool().readRaw(newFile, {
      readArgs: ['-validate', '-warning', '-a', '-XMP:all'],
    });
    expect(read).toMatchObject({
      CountedAt: '2026:12:05 14:03:00Z',
      LikeCount: 340,
      Rating: 4,
      Subject: ['beach', 'Tom & Ann', '海辺'],
      // Nothing new: ExifTool warns of the JPEG compression sharp gives a TIFF, for one.
      Validate: await validationOf(file),
    });
    const siteCounts = { countedMs: Date.parse('2026-12-05T14:03:00Z'), likeCount: 340 };
    await expect(readExif(newFile)).resolves.toMatchObject({ rating: 4, siteCounts });
    await expect(readXmpOfPhoto(newFile)).resolves.toMatchObject({ rating: 4 });
    const [before, after] = await Promise.all([file, newFile].map((each) => pixelsOf(each)));
    expect(after?.equals(before ?? Buffer.alloc(0))).toBe(true);
  },
);

test.each(['gif', 'webp'] as const)(
  'every frame of an animated %s is the same once it is rated',
  async (format) => {
    const file = path.join(await folder(), `animated.${format}`);
    const frames = await Promise.all(
      ['red', 'lime', 'blue'].map((background) =>
        sharp({ create: { background, channels: 4, height: 8, width: 8 } })
          .png()
          .toBuffer(),
      ),
    );
    await sharp(frames, { join: { animated: true } })
      .toFormat(format, { delay: [100, 200, 300], loop: 3 })
      .toFile(file);
    const newFile = path.join(path.dirname(file), `rated.${format}`);
    await writeNewPhotoWithTags({ changes: { rating: 3 }, newFile, photo: file });
    await expect(ratingExifToolReads(newFile)).resolves.toBe(3);
    const [before, after] = await Promise.all(
      [file, newFile].map(async (each) => {
        const image = sharp(each, { animated: true });
        const { delay, loop, pages } = await image.metadata();
        return { delay, loop, pages, pixels: await image.raw().toBuffer() };
      }),
    );
    expect(before).toMatchObject({ delay: [100, 200, 300], loop: 3, pages: 3 });
    expect(after).toEqual(before);
  },
);

test('a photo file-tags refuses is rated with ExifTool instead', async () => {
  const file = await photo('photo.avif');
  // An empty box like the one Samsung's phones add, which file-tags leaves alone.
  await appendFile(file, Buffer.from('\0\0\0\bsefd', 'latin1'));
  const newFile = path.join(path.dirname(file), 'rated.avif');
  await expect(
    writeNewPhotoWithTags({ changes: { rating: 2 }, newFile, photo: file }),
  ).rejects.toThrow('sefd');
  await writeNewPhotoWithRating({ newFile, photo: file, rating: 2 });
  await expect(ratingExifToolReads(newFile)).resolves.toBe(2);
});

test.each(['webp', 'avif', 'png'])(
  'a %s photo named as a JPEG is rated, and read',
  async (format) => {
    const original = await photo(`photo.${format}`);
    const misnamed = path.join(path.dirname(original), 'misnamed.jpg');
    await copyFile(original, misnamed);
    const newFile = path.join(path.dirname(original), 'rated.jpg');
    await writeNewPhotoWithTags({ changes: { rating: 2 }, newFile, photo: misnamed });
    await expect(readExif(newFile)).resolves.toMatchObject({ rating: 2 });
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
    await writeVideoRating(file, 3);
    await expect(readExif(file)).resolves.toEqual({ rating: 3 });
    expect((await stat(file)).ino).toBe(before.ino);
    await writeVideoRating(file, null);
    await expect(readExif(file)).resolves.toEqual({});
  },
);

test('a video that isn’t laid out as its format says has no details, and is refused a rating', async () => {
  const file = path.join(await folder(), 'broken.mp4');
  await writeFile(file, 'not a video');
  await expect(readExif(file)).resolves.toEqual({});
  await expect(writeVideoRating(file, 3)).rejects.toThrow(TagsError);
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
