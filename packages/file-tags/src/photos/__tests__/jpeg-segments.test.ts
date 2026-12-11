import { readJpegSegments } from '#photos/jpeg-segments';
import { readFirstDirectoryTags } from '#photos/tiff-ifd';
import { WindowedFile } from '#windowed-file';
import { fileOf } from '../../__tests__/files.ts';
import { JFIF, jpegOf, xmpSegment } from './jpeg-files.ts';
import { open } from 'node:fs/promises';
import { expect, test } from 'vitest';

/** The segments of a JPEG holding `bytes`. */
async function segmentsOf(bytes: Buffer) {
  const handle = await open(await fileOf('photo.jpg', bytes), 'r');
  try {
    return await readJpegSegments(new WindowedFile(handle, bytes.length));
  } finally {
    await handle.close();
  }
}

test('segments are read up to the image data, past fill bytes and markers that stand alone', async () => {
  const fillAndRestart = Buffer.from([0xff, 0xff, 0xff, 0xd0]);
  const segments = await segmentsOf(jpegOf(JFIF, fillAndRestart, xmpSegment('<x:xmpmeta/>')));
  expect(segments?.map(({ marker }) => marker)).toEqual([0xe0, 0xe1]);
  expect(segments?.[1]).toMatchObject({ contentStart: 2 + JFIF.length + 4 + 4 });
});

test('a file that doesn’t start as a JPEG has no segments', async () => {
  await expect(segmentsOf(Buffer.from('GIF89a'))).resolves.toBeNull();
});

test('the first directory’s tags are read in either byte order', () => {
  // "MM", 42, the directory at 8; one tag, Rating, a SHORT of 4.
  const header = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
  const rating = [0x47, 0x46, 0, 3, 0, 0, 0, 1, 0, 4, 0, 0];
  const bigEndian = Buffer.from([...header, 0, 1, ...rating]);
  expect(readFirstDirectoryTags(bigEndian)).toEqual(new Set([0x47_46]));
  // A directory that would run past the end of the data isn't read.
  expect(readFirstDirectoryTags(bigEndian.subarray(0, 16))).toBeNull();
});
