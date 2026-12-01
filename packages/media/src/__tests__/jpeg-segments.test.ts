import { holdsJpegDetails } from '#jpeg-segments';
import { expect, test } from 'vitest';

/** A segment of `kind` holding `size` bytes after its length. */
function segment(kind: number, size: number) {
  const bytes = Buffer.alloc(4 + size);
  bytes[0] = 0xff;
  bytes[1] = kind;
  bytes.writeUInt16BE(2 + size, 2);
  return bytes;
}

const START = Buffer.from([0xff, 0xd8]);
const EXIF = segment(0xe1, 100);
const TABLES = segment(0xdb, 60);
const SCAN = segment(0xda, 10);

test('bytes that reach the image data hold the details before it', () => {
  expect(holdsJpegDetails(Buffer.concat([START, EXIF, TABLES, SCAN]))).toBe(true);
  // Padding before a marker is skipped.
  const padded = Buffer.concat([START, Buffer.from([0xff]), EXIF, SCAN]);
  expect(holdsJpegDetails(padded)).toBe(true);
});

test('bytes that end before the image data do not', () => {
  const whole = Buffer.concat([START, EXIF, TABLES, SCAN]);
  // Ending inside the tables, or right after them.
  expect(holdsJpegDetails(whole.subarray(0, START.length + EXIF.length + 10))).toBe(false);
  expect(holdsJpegDetails(whole.subarray(0, START.length + EXIF.length + TABLES.length))).toBe(
    false,
  );
});

test('bytes that are not a JPEG do not', () => {
  expect(holdsJpegDetails(Buffer.from('\u0089PNG\r\n'))).toBe(false);
  const notSegments = Buffer.concat([START, Buffer.from('not a segment')]);
  expect(holdsJpegDetails(notSegments)).toBe(false);
  expect(holdsJpegDetails(Buffer.alloc(0))).toBe(false);
});
