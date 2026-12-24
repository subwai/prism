import { readExif } from '#exif';
import { closeExifTool, ratingsExifTool } from '#exiftool';
import { validationOf } from './photo-validation.ts';
import { writeNewPhotoWithTags } from '@prism/file-tags';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

/** Three pages of noise, which compresses badly, so the file is hundreds of KB. */
async function noisyPages() {
  const noise = { mean: 128, sigma: 30, type: 'gaussian' } as const;
  const create = { background: 'gray', channels: 3, height: 300, noise, width: 400 } as const;
  const pages = await Promise.all([1, 2, 3].map(() => sharp({ create }).png().toBuffer()));
  return sharp(pages, { join: { animated: true } });
}

/** A checksum of the pixels of each page of the TIFF `file`. */
async function pagesOf(file: string) {
  const { pages = 1 } = await sharp(file).metadata();
  return Promise.all(
    Array.from({ length: pages }, async (_unused, page) => {
      const pixels = await sharp(file, { page }).raw().toBuffer();
      return createHash('sha256').update(pixels).digest('hex');
    }),
  );
}

test.each(['none', 'lzw', 'deflate', 'jpeg'] as const)(
  'every page of a TIFF compressed with %s decodes the same after its tags are written',
  async (compression) => {
    const root = await mkdtemp(path.join(tmpdir(), 'tiff-ratings-'));
    onTestFinished(() => rm(root, { force: true, recursive: true }));
    const file = path.join(root, 'pages.tif');
    await (await noisyPages()).tiff({ compression }).toFile(file);
    // ExifTool puts the camera's name near the start, far from where new directories go.
    await ratingsExifTool().write(
      file,
      { Make: 'Canon', Model: 'Canon EOS R5' },
      { writeArgs: ['-overwrite_original'] },
    );
    const before = { pages: await pagesOf(file), validation: await validationOf(file) };
    expect(before.pages).toHaveLength(3);
    const rated = `${file}-rated.tif`;
    await writeNewPhotoWithTags({ changes: { rating: 3 }, newFile: rated, photo: file });
    // Too long for the room the first write left, so this one adds another directory.
    const keywords = Array.from({ length: 200 }, (_unused, index) => `keyword ${index}`);
    const tagged = `${file}-tagged.tif`;
    await writeNewPhotoWithTags({ changes: { keywords }, newFile: tagged, photo: rated });
    for (const written of [rated, tagged]) {
      expect({ pages: await pagesOf(written), validation: await validationOf(written) }).toEqual(
        before,
      );
    }
    await expect(readExif(tagged)).resolves.toEqual({
      camera: 'Canon EOS R5',
      rating: 3,
      tags: keywords,
    });
  },
);
