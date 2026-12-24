import { canTagPhoto, readPhotoTags, TagsError, writeNewPhotoWithTags } from '#index';
import { gifFormat } from '#photos/gif';
import { heifFormat } from '#photos/heif/heif';
import { jpegFormat } from '#photos/jpeg/jpeg-format';
import { PHOTO_START_BYTES, type PhotoFormat } from '#photos/photo-format';
import { pngFormat } from '#photos/png';
import { tiffFormat } from '#photos/tiff/tiff';
import { webpFormat } from '#photos/webp/webp';
import { bytesOf, fileOf } from '../../__tests__/files.ts';
import { packetWith } from './photo-changes.ts';
import { chunk, pngOf, xmpChunk } from './png-files.ts';
import { access, chmod, stat } from 'node:fs/promises';
import { expect, test } from 'vitest';

const COUNTS = { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 340 };

/** A photo with `chunks` before its image, and a free name beside it. */
async function photoOf(...chunks: Buffer[]) {
  const photo = await fileOf('photo.png', pngOf(chunks));
  return { newFile: `${photo}-new`, photo };
}

test('every tag is written into a new photo, and the old one is left as it was', async () => {
  const { newFile, photo } = await photoOf();
  const before = await bytesOf(photo);
  const keywords = ['beach', 'Tom & Ann <3', '海辺'];
  await writeNewPhotoWithTags({
    changes: { keywords: [...keywords, 'BEACH'], rating: 4, siteCounts: COUNTS },
    newFile,
    photo,
  });
  expect((await bytesOf(photo)).equals(before)).toBe(true);
  const renamed = await fileOf('new.PNG', await bytesOf(newFile));
  await expect(readPhotoTags(renamed)).resolves.toEqual({
    isRatedBySite: false,
    keywords,
    rating: 4,
    siteCounts: COUNTS,
  });
});

test('what a change leaves out stays, and null or an empty list takes a tag out', async () => {
  const { newFile, photo } = await photoOf(xmpChunk(packetWith("xmp:Rating='2' xmp:Label='Red'")));
  await writeNewPhotoWithTags({ changes: { keywords: ['a', 'b'] }, newFile, photo });
  const tagged = await fileOf('tagged.png', await bytesOf(newFile));
  await expect(readPhotoTags(tagged)).resolves.toMatchObject({ keywords: ['a', 'b'], rating: 2 });
  await writeNewPhotoWithTags({
    changes: { keywords: [], rating: null },
    newFile: `${tagged}-new`,
    photo: tagged,
  });
  const bytes = await bytesOf(`${tagged}-new`);
  const cleared = await fileOf('cleared.png', bytes);
  await expect(readPhotoTags(cleared)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  expect(bytes.includes("xmp:Label='Red'")).toBe(true);
});

test('a site’s rating is marked as one', async () => {
  const { newFile, photo } = await photoOf();
  await writeNewPhotoWithTags({ changes: { rating: 3, source: 'site' }, newFile, photo });
  const rated = await fileOf('rated.png', await bytesOf(newFile));
  await expect(readPhotoTags(rated)).resolves.toMatchObject({ isRatedBySite: true, rating: 3 });
});

test('taking the rating out of a photo with no XMP adds none', async () => {
  const { newFile, photo } = await photoOf(chunk('tEXt', 'Comment\0hello'));
  await writeNewPhotoWithTags({ changes: { rating: null }, newFile, photo });
  expect((await bytesOf(newFile)).equals(await bytesOf(photo))).toBe(true);
});

test('the new photo has the permissions of the old one', async () => {
  const { newFile, photo } = await photoOf();
  await chmod(photo, 0o640);
  await writeNewPhotoWithTags({ changes: { rating: 1 }, newFile, photo });
  expect((await stat(newFile)).mode).toBe((await stat(photo)).mode);
});

test('a refused photo leaves no new file, and a file already there is never written over', async () => {
  const broken = await fileOf('broken.png', Buffer.from('not a PNG'));
  const newFile = `${broken}-new`;
  await expect(
    writeNewPhotoWithTags({ changes: { rating: 1 }, newFile, photo: broken }),
  ).rejects.toThrow(TagsError);
  await expect(access(newFile)).rejects.toThrow('ENOENT');
  const { photo } = await photoOf();
  await expect(
    writeNewPhotoWithTags({ changes: { rating: 1 }, newFile: broken, photo }),
  ).rejects.toThrow('EEXIST');
  expect((await bytesOf(broken)).toString()).toBe('not a PNG');
});

test('what a photo is comes from its contents, not from its extension', async () => {
  const misnamed = await fileOf('photo.jpg', pngOf([]));
  const newFile = `${misnamed}-new.webp`;
  await writeNewPhotoWithTags({ changes: { rating: 5 }, newFile, photo: misnamed });
  await expect(readPhotoTags(newFile)).resolves.toMatchObject({ rating: 5 });
});

test.each<[string, PhotoFormat, Buffer]>([
  ['GIF', gifFormat, Buffer.from('GIF89a\0\0\0\0\0\0')],
  ['HEIC', heifFormat, Buffer.from('\0\0\0\u0018ftypheic')],
  ['JPEG', jpegFormat, Buffer.from('ffd8ffe000104a4649460001', 'hex')],
  ['PNG', pngFormat, pngOf([]).subarray(0, 12)],
  ['little-endian TIFF', tiffFormat, Buffer.from('II*\0\b\0\0\0\0\0\0\0')],
  ['big-endian TIFF', tiffFormat, Buffer.from('MM\0*\0\0\0\b\0\0\0\0')],
  ['WebP', webpFormat, Buffer.from('RIFF\0\0\0\0WEBP')],
])('a %s is recognised by its start, and by its own format only', (_kind, expected, start) => {
  const formats = [gifFormat, heifFormat, jpegFormat, pngFormat, tiffFormat, webpFormat];
  expect(start).toHaveLength(PHOTO_START_BYTES);
  expect(formats.filter((format) => format.startsAs(start))).toEqual([expected]);
  // A file cut short, or empty, is of no kind rather than an error.
  expect(formats.some((format) => format.startsAs(Buffer.alloc(0)))).toBe(false);
});

test('impossible changes and other formats are refused', async () => {
  const { newFile, photo } = await photoOf();
  await expect(
    writeNewPhotoWithTags({ changes: { keywords: ['a\u0001b'] }, newFile, photo }),
  ).rejects.toThrow('can’t keep');
  await expect(
    writeNewPhotoWithTags({
      changes: { siteCounts: { ...COUNTS, likeCount: -1 } },
      newFile,
      photo,
    }),
  ).rejects.toThrow('likeCount');
  expect(canTagPhoto('photo.PNG')).toBe(true);
  expect(canTagPhoto('photo.bmp')).toBe(false);
  await expect(readPhotoTags('photo.bmp')).rejects.toThrow(TagsError);
  const text = await fileOf('photo.jpg', Buffer.from('not a photo'));
  await expect(readPhotoTags(text)).rejects.toThrow('isn’t a kind of photo');
});
