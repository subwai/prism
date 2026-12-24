import { EXIF_RATING, readFirstDirectoryTags } from '#photos/tiff-ifd';
import { webpFormat } from '#photos/webp/webp';
import { newPhotoOf, packetWith, xmpIn } from '../../__tests__/photo-changes.ts';
import { readsForXmp } from '../../__tests__/read-counts.ts';
import { chunk, exifChunk, extendedHeader, losslessImage, LOSSY, webpOf } from './webp-files.ts';
import { expect, test } from 'vitest';

/* eslint-disable no-bitwise -- a header's flags are bits of one byte */

const OLD = packetWith("xmp:Rating='2'");
const NEW = packetWith("xmp:Rating='5' xmp:Label='海辺, a longer packet than the old one'");

const ANIMATION = 0x02;
const XMP = 0x04;
const EXIF = 0x08;
const ALPHA = 0x10;
const PROFILE = 0x20;

const xmpChunk = (packet: string) => chunk('XMP ', packet);
const ICC = chunk('ICCP', 'a colour profile');
const UNKNOWN = chunk('ABCD', 'kept');
const FRAMES = [chunk('ANIM', '6 byte'), chunk('ANMF', 'one frame'), chunk('ANMF', 'another')];

test.each([
  ['lossy', LOSSY, 0],
  ['lossless', losslessImage(false), 0],
  ['lossless and transparent', losslessImage(true), ALPHA],
])('a simple %s WebP becomes an extended one to hold XMP', async (_kind, image, alpha) => {
  const written = await newPhotoOf(webpFormat, webpOf(image), { packet: NEW });
  const expected = webpOf(extendedHeader(XMP | alpha), image, xmpChunk(NEW));
  expect(written.equals(expected)).toBe(true);
  await expect(xmpIn(webpFormat, written)).resolves.toBe(NEW);
});

test('EXIF and unknown chunks a simple WebP wrongly holds are kept, and said to be there', async () => {
  const exif = exifChunk([0x01_0f]);
  const written = await newPhotoOf(webpFormat, webpOf(LOSSY, exif, UNKNOWN), { packet: NEW });
  const expected = webpOf(extendedHeader(XMP | EXIF), LOSSY, exif, xmpChunk(NEW), UNKNOWN);
  expect(written.equals(expected)).toBe(true);
});

test('an animation, a colour profile and unknown chunks are kept, with XMP ahead of the last', async () => {
  const flags = ANIMATION | PROFILE;
  const photo = webpOf(extendedHeader(flags), ICC, ...FRAMES, UNKNOWN);
  const written = await newPhotoOf(webpFormat, photo, { packet: NEW });
  const expected = webpOf(extendedHeader(flags | XMP), ICC, ...FRAMES, xmpChunk(NEW), UNKNOWN);
  expect(written.equals(expected)).toBe(true);
});

test.each([
  ['shorter', NEW, OLD],
  ['longer', OLD, NEW],
])('XMP is replaced by a %s packet', async (_length, before, after) => {
  const photo = webpOf(extendedHeader(XMP), LOSSY, xmpChunk(before), UNKNOWN);
  const written = await newPhotoOf(webpFormat, photo, { packet: after });
  const expected = webpOf(extendedHeader(XMP), LOSSY, xmpChunk(after), UNKNOWN);
  expect(written.equals(expected)).toBe(true);
});

test('XMP under a misspelled kind is read, and written under the right one', async () => {
  const photo = webpOf(extendedHeader(0), LOSSY, chunk('XMP\0', OLD));
  await expect(xmpIn(webpFormat, photo)).resolves.toBe(OLD);
  const written = await newPhotoOf(webpFormat, photo, { packet: NEW });
  const expected = webpOf(extendedHeader(XMP), LOSSY, xmpChunk(NEW));
  expect(written.equals(expected)).toBe(true);
});

test.each([
  ['laid out as it should be', ''],
  ['that starts as a JPEG’s does', 'Exif\0\0'],
])('a rating Windows wrote is taken out of EXIF %s', async (_layout, prefix) => {
  const header = extendedHeader(EXIF);
  const photo = webpOf(header, LOSSY, exifChunk([0x01_0f, EXIF_RATING, 0x01_10], prefix));
  const written = await newPhotoOf(webpFormat, photo, { exifTagsToRemove: new Set([EXIF_RATING]) });
  expect(written).toHaveLength(photo.length);
  const exifStart = webpOf(header, LOSSY).length;
  expect(written.subarray(0, exifStart).equals(photo.subarray(0, exifStart))).toBe(true);
  const content = written.subarray(exifStart + 8);
  expect(content.toString('latin1', 0, prefix.length)).toBe(prefix);
  expect(readFirstDirectoryTags(content.subarray(prefix.length))).toEqual(
    new Set([0x01_0f, 0x01_10]),
  );
});

test('bytes after the end of the WebP are kept, and not counted in its length', async () => {
  const rest = Buffer.from('more than the WebP');
  const photo = Buffer.concat([webpOf(LOSSY), rest]);
  const written = await newPhotoOf(webpFormat, photo, { packet: NEW });
  const expected = webpOf(extendedHeader(XMP), LOSSY, xmpChunk(NEW));
  expect(written.equals(Buffer.concat([expected, rest]))).toBe(true);
});

test('a WebP with no XMP and nothing to write stays as it is', async () => {
  const photo = webpOf(LOSSY);
  await expect(xmpIn(webpFormat, photo)).resolves.toBeNull();
  expect((await newPhotoOf(webpFormat, photo, {})).equals(photo)).toBe(true);
});

test('a WebP takes one read, and one more for what follows a large image', async () => {
  const large = chunk('VP8 ', Buffer.alloc(1024 * 1024));
  const tagged = webpOf(extendedHeader(XMP), large, xmpChunk(OLD));
  await expect(readsForXmp(webpFormat, webpOf(LOSSY))).resolves.toBe(1);
  await expect(readsForXmp(webpFormat, webpOf(large))).resolves.toBe(1);
  await expect(readsForXmp(webpFormat, tagged)).resolves.toBe(2);
});

const notWholeImage = Buffer.from(LOSSY);
notWholeImage[8] = 0x11;
const wrongLength = webpOf(LOSSY);
wrongLength.writeUInt32LE(wrongLength.length, 4);
const longChunk = webpOf(LOSSY);
longChunk.writeUInt32LE(5000, 16);

test.each([
  ['isn’t a WebP', Buffer.from('RIFF????WAVEfmt ')],
  ['is empty', Buffer.alloc(0)],
  ['holds nothing', webpOf()],
  ['is cut short in its image', webpOf(LOSSY).subarray(0, 400)],
  ['is shorter than its header says', wrongLength],
  ['has a chunk that runs past its end', longChunk],
  ['has part of a chunk at its end', webpOf(LOSSY, Buffer.from('EXIF'))],
  ['has zeros for chunks', webpOf(LOSSY, Buffer.alloc(80))],
  ['has two XMP packets', webpOf(extendedHeader(XMP), LOSSY, xmpChunk(OLD), chunk('XMP\0', OLD))],
  ['has XMP that isn’t a packet', webpOf(extendedHeader(XMP), LOSSY, xmpChunk('junk'))],
  ['starts with an unknown chunk', webpOf(UNKNOWN, LOSSY)],
  ['has a colour profile and no extended header', webpOf(LOSSY, ICC)],
  ['has an extended header cut short', webpOf(chunk('VP8X', 'short'), LOSSY)],
  ['has an image that isn’t whole', webpOf(notWholeImage)],
  ['has a lossless image with a wrong start', webpOf(chunk('VP8L', 'not lossless'))],
])('a file that %s is refused', async (_problem, photo) => {
  // Its XMP is always read before a new photo is planned, and either may refuse it.
  const readAndPlan = async () => {
    await xmpIn(webpFormat, photo);
    await newPhotoOf(webpFormat, photo, { packet: NEW });
  };
  await expect(readAndPlan()).rejects.toThrow(/WebP|XMP/u);
});
