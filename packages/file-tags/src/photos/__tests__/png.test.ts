import { pngFormat } from '#photos/png';
import { EXIF_RATING, readFirstDirectoryTags } from '#photos/tiff-ifd';
import { exifSegment } from './jpeg-files.ts';
import { newPhotoOf, packetWith, xmpIn } from './photo-changes.ts';
import { chunk, END, HEADER, IMAGE, PNG_SIGNATURE, pngOf, xmpChunk } from './png-files.ts';
import { deflateSync } from 'node:zlib';
import { expect, test } from 'vitest';

const OLD = packetWith("xmp:Rating='2'");
const NEW = packetWith("xmp:Rating='5' xmp:Label='a longer packet than the old one'");
const COMMENT = chunk('tEXt', 'Comment\0kept as it is');

/** EXIF as an eXIf chunk holds it: TIFF data with no name before it. */
function exifChunk(tags: number[]): Buffer {
  return chunk('eXIf', exifSegment(tags).subarray('????Exif\0\0'.length));
}

test('XMP goes right after the header of a PNG that has none', async () => {
  const written = await newPhotoOf(pngFormat, pngOf([COMMENT]), { packet: NEW });
  const expected = pngOf([xmpChunk(NEW), COMMENT]);
  expect(written.equals(expected)).toBe(true);
});

test.each([
  ['shorter', NEW, OLD],
  ['longer', OLD, NEW],
])('XMP is replaced by a %s packet', async (_length, before, after) => {
  const photo = pngOf([xmpChunk(before), COMMENT]);
  const written = await newPhotoOf(pngFormat, photo, { packet: after });
  const expected = pngOf([xmpChunk(after), COMMENT]);
  expect(written.equals(expected)).toBe(true);
});

test('XMP elsewhere in the file moves to right after the header', async () => {
  const expected = pngOf([xmpChunk(NEW), COMMENT]);
  const early = await newPhotoOf(pngFormat, pngOf([COMMENT, xmpChunk(OLD)]), { packet: NEW });
  expect(early.equals(expected)).toBe(true);
  const late = await newPhotoOf(pngFormat, pngOf([COMMENT], [xmpChunk(OLD)]), { packet: NEW });
  expect(late.equals(expected)).toBe(true);
});

test('bytes after the end of the PNG are kept', async () => {
  const trailer = Buffer.from('a motion photo’s video');
  const photo = Buffer.concat([pngOf(), trailer]);
  const written = await newPhotoOf(pngFormat, photo, { packet: NEW });
  const newPhoto = pngOf([xmpChunk(NEW)]);
  expect(written.equals(Buffer.concat([newPhoto, trailer]))).toBe(true);
});

test('compressed XMP is read, and written uncompressed', async () => {
  const name = Buffer.from('XML:com.adobe.xmp\0\u0001\0en\0name\0');
  const content = Buffer.concat([name, deflateSync(OLD)]);
  const photo = pngOf([chunk('iTXt', content)]);
  await expect(xmpIn(pngFormat, photo)).resolves.toBe(OLD);
  const written = await newPhotoOf(pngFormat, photo, { packet: NEW });
  const expected = pngOf([xmpChunk(NEW)]);
  expect(written.equals(expected)).toBe(true);
});

test('a rating Windows wrote in EXIF is taken out, and the rest of the EXIF kept', async () => {
  const photo = pngOf([exifChunk([0x01_0f, EXIF_RATING, 0x01_10])]);
  const written = await newPhotoOf(pngFormat, photo, { exifTagsToRemove: new Set([EXIF_RATING]) });
  expect(written).toHaveLength(photo.length);
  const exif = written.subarray(PNG_SIGNATURE.length + HEADER.length + 8);
  expect(readFirstDirectoryTags(exif)).toEqual(new Set([0x01_0f, 0x01_10]));
  // Its checksum is right, or this second change would be refused.
  await expect(
    newPhotoOf(pngFormat, written, { exifTagsToRemove: new Set([0x01_0f]) }),
  ).resolves.toHaveLength(photo.length);
});

test('a PNG with no XMP and nothing to write stays as it is', async () => {
  const photo = pngOf([COMMENT]);
  await expect(xmpIn(pngFormat, photo)).resolves.toBeNull();
  expect((await newPhotoOf(pngFormat, photo, {})).equals(photo)).toBe(true);
});

const damagedChecksum = xmpChunk(OLD);
damagedChecksum[30] = 0;

test.each([
  ['isn’t a PNG', Buffer.from('GIF89a, not a PNG')],
  ['is empty', Buffer.alloc(0)],
  ['has no header', Buffer.concat([PNG_SIGNATURE, IMAGE, END])],
  ['has no end', Buffer.concat([PNG_SIGNATURE, HEADER, IMAGE])],
  ['is cut short in its image', pngOf().subarray(0, 400)],
  ['has two XMP packets', pngOf([xmpChunk(OLD)], [xmpChunk(NEW)])],
  ['has XMP that doesn’t match its checksum', pngOf([damagedChecksum])],
  ['has XMP in a plain text chunk', pngOf([chunk('tEXt', `XML:com.adobe.xmp\0${OLD}`)])],
  ['has an XMP chunk cut short', pngOf([chunk('iTXt', 'XML:com.adobe.xmp\0\0')])],
  ['has damaged compressed XMP', pngOf([chunk('iTXt', 'XML:com.adobe.xmp\0\u0001\0\0\0junk')])],
])('a file that %s is refused', async (_problem, photo) => {
  // Its XMP is always read before a new photo is planned, and either may refuse it.
  const readAndPlan = async () => {
    await xmpIn(pngFormat, photo);
    await newPhotoOf(pngFormat, photo, { packet: NEW });
  };
  await expect(readAndPlan()).rejects.toThrow('PNG');
});

test('metadata kept as hexadecimal text is refused', async () => {
  const photo = pngOf([chunk('zTXt', 'Raw profile type exif\0\0')]);
  await expect(newPhotoOf(pngFormat, photo, { packet: NEW })).rejects.toThrow('as text');
});
