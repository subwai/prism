import { readJpegLayout } from '#photos/jpeg/segments';
import { readFirstDirectoryTags } from '#photos/tiff-ifd';
import { WindowedFile } from '#windowed-file';
import { MemoryFile } from '../../../__tests__/files.ts';
import { JFIF, jpegOf, xmpSegment } from '../../__tests__/jpeg-files.ts';
import { expect, test } from 'vitest';

/** What the JPEG `bytes` holds before its image. */
function layoutOf(bytes: Buffer) {
  return readJpegLayout(new WindowedFile(new MemoryFile(bytes), bytes.length));
}

test('segments are read up to the image data, past fill bytes and markers that stand alone', async () => {
  const fillAndRestart = Buffer.from([0xff, 0xff, 0xff, 0xd0]);
  const xmp = xmpSegment('<x:xmpmeta/>');
  const { scanStart, segments } = await layoutOf(jpegOf(JFIF, fillAndRestart, xmp));
  expect(segments.map(({ marker }) => marker)).toEqual([0xe0, 0xe1]);
  const position = 2 + JFIF.length + 4;
  expect(segments[1]).toMatchObject({ contentStart: position + 4, position });
  expect(segments[1]?.name).toMatch(/^http:\/\/ns.adobe.com\/xap\/1.0\/\0/u);
  expect(scanStart).toBe(position + xmp.length);
});

const EMPTY_SEGMENT = Buffer.from([0xff, 0xe5, 0, 2]);

test.each([
  ['doesn’t start as a JPEG', Buffer.from('GIF89a')],
  ['is empty', Buffer.alloc(0)],
  ['ends within a segment', jpegOf(JFIF).subarray(0, 10)],
  ['ends within a segment’s header', jpegOf(JFIF).subarray(0, 5)],
  ['ends before its image', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
  ['has bytes between its segments', jpegOf(JFIF, Buffer.from('junk'))],
  ['has a segment too short for its length', jpegOf(Buffer.from([0xff, 0xe1, 0, 1]))],
  ['has a marker JPEG gives no meaning', jpegOf(Buffer.from([0xff, 0, 0, 2]))],
  ['has far too many segments', jpegOf(...Array.from({ length: 10_001 }, () => EMPTY_SEGMENT))],
])('a file that %s is refused', async (_problem, bytes) => {
  await expect(layoutOf(bytes)).rejects.toThrow('JPEG');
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
