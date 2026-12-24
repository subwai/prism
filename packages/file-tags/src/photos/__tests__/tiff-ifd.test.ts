import {
  EXIF_RATING,
  EXIF_RATING_PERCENT,
  readFirstDirectoryTags,
  withoutFirstDirectoryTags,
} from '#photos/tiff-ifd';
import { expect, test } from 'vitest';

const MAKE = 0x01_0f;
const MODEL = 0x01_10;
/** Where the directory after the first one is, which must not be lost. */
const NEXT_DIRECTORY = 1234;
/** What an entry's offset might point at: it must stay where it is. */
const VALUES = Buffer.from('Canon\0');

/** TIFF data whose first directory holds `tags`, each with its own number as its value. */
function tiffOf(tags: number[], isLittleEndian: boolean): Buffer {
  const bytes = Buffer.alloc(8 + 2 + tags.length * 12 + 4);
  const short = (value: number, at: number) =>
    isLittleEndian ? bytes.writeUInt16LE(value, at) : bytes.writeUInt16BE(value, at);
  const long = (value: number, at: number) =>
    isLittleEndian ? bytes.writeUInt32LE(value, at) : bytes.writeUInt32BE(value, at);
  bytes.write(isLittleEndian ? 'II' : 'MM', 'latin1');
  short(42, 2);
  long(8, 4);
  short(tags.length, 8);
  for (const [index, tag] of tags.entries()) {
    const entry = 10 + index * 12;
    short(tag, entry);
    short(4, entry + 2);
    long(1, entry + 4);
    long(tag, entry + 8);
  }
  long(NEXT_DIRECTORY, bytes.length - 4);
  return Buffer.concat([bytes, VALUES]);
}

test.each([
  ['little-endian', true],
  ['big-endian', false],
])('tags are taken out of %s EXIF without moving anything else', (_order, isLittleEndian) => {
  const before = tiffOf([MAKE, EXIF_RATING, MODEL, EXIF_RATING_PERCENT], isLittleEndian);
  const after = withoutFirstDirectoryTags(before, new Set([EXIF_RATING, EXIF_RATING_PERCENT]));
  // The same as EXIF that never held them, then the room they leave, then the values.
  const never = tiffOf([MAKE, MODEL], isLittleEndian).subarray(0, -VALUES.length);
  const expected = Buffer.concat([never, Buffer.alloc(24), VALUES]);
  expect(after?.equals(expected)).toBe(true);
  expect(readFirstDirectoryTags(before)?.size).toBe(4);
});

test('EXIF without the tags needs no change', () => {
  expect(withoutFirstDirectoryTags(tiffOf([MAKE], true), new Set([EXIF_RATING]))).toBeNull();
  expect(withoutFirstDirectoryTags(Buffer.from('anything'), new Set())).toBeNull();
});

test('EXIF that can’t be read is refused', () => {
  const cut = tiffOf([EXIF_RATING], true).subarray(0, 23);
  expect(() => withoutFirstDirectoryTags(cut, new Set([EXIF_RATING]))).toThrow('cut short');
  expect(() => withoutFirstDirectoryTags(Buffer.from('junk'), new Set([EXIF_RATING]))).toThrow(
    'can’t be read',
  );
});
