import { readExif } from '#exif';
import { windowExifTool } from '#exiftool';
import { ratingFrom } from '#ratings';
import type { WriteTags } from 'exiftool-vendored';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { onTestFinished } from 'vitest';

/** A folder of its own for the test, deleted after it. */
export async function folder() {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-ratings-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

// An HEVC photo, made with `sips` on macOS, as Sharp's build neither writes nor reads HEVC.
const HEVC_PHOTO = path.join(import.meta.dirname, 'fixtures', 'hevc.heic');

/** A small photo named `name`, of the kind its extension says. */
export async function photo(name: string) {
  const file = path.join(await folder(), name);
  if (name.endsWith('.heic')) {
    await copyFile(HEVC_PHOTO, file);
    return file;
  }
  const image = sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } });
  await image.toFormat(path.extname(name).slice(1) as 'jpeg').toFile(file);
  return file;
}

/** Rates the photo `file` with ExifTool, as many other programs do, or takes its rating out. */
export async function rateWithExifTool(file: string, rating: number | null) {
  // ExifTool's types name tags without their group, but it reads them with it.
  await windowExifTool().write(file, { 'XMP-xmp:Rating': rating } as WriteTags, {
    writeArgs: ['-overwrite_original'],
  });
}

/** The rating ExifTool reads from the photo's XMP. */
export async function ratingExifToolReads(file: string) {
  const tags = await windowExifTool().readRaw(file, { readArgs: ['-XMP-xmp:Rating'] });
  return ratingFrom(tags.Rating);
}

/** Both readers' ratings of the photo: its details' rating, and ExifTool's. */
export async function ratingsRead(file: string) {
  return { details: (await readExif(file)).rating, exifTool: await ratingExifToolReads(file) };
}
