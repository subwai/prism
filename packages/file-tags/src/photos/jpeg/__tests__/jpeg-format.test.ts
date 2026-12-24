import { jpegFormat } from '#photos/jpeg/jpeg-format';
import {
  EXIF_KEYWORDS,
  EXIF_RATING,
  EXIF_RATING_PERCENT,
  readFirstDirectoryTags,
} from '#photos/tiff-ifd';
import { withXmpTags } from '#xmp-tags';
import {
  exifSegment,
  expectBytes,
  extendedXmpSegments,
  JFIF,
  jpegOf,
  lightroomPacket,
  segment,
  xmpSegment,
} from '../../__tests__/jpeg-files.ts';
import { newPhotoOf, packetWith, xmpIn } from '../../__tests__/photo-changes.ts';
import { expect, test } from 'vitest';

const OLD = packetWith("xmp:Rating='2'");
const NEW = packetWith("xmp:Rating='5' xmp:Label='a longer packet than the old one'");
const EXIF = exifSegment([0x01_0f, 0x01_10]);
const COMMENT = segment(0xfe, 'kept as it is');
const COLOUR_PROFILE = segment(0xe2, 'ICC_PROFILE\0\u0001\u0001a profile');
const ADOBE = segment(0xee, 'Adobe\0d\0\0\0\0\u0001');
/** Bytes 0xFF, which JPEG allows before any marker. */
const FILL = Buffer.from([0xff, 0xff, 0xff]);

/** An XMP segment of `packet` with 2 KB of room, marked as one that can be edited. */
function roomyXmpSegment(packet: string): Buffer {
  const [text = ''] = packet.split("\n<?xpacket end='r'?>");
  return xmpSegment(`${text}${' '.repeat(2048)}\n<?xpacket end='w'?>`);
}

test.each([
  ['JFIF and EXIF', [JFIF, EXIF], [COLOUR_PROFILE, COMMENT]],
  ['JFIF, without EXIF', [JFIF], [COLOUR_PROFILE]],
  ['EXIF, without JFIF', [EXIF], [COMMENT]],
  ['EXIF that comes late', [COMMENT, COLOUR_PROFILE, EXIF], [ADOBE]],
  ['the start, before Adobe’s segment', [], [ADOBE]],
  ['the start, before a comment', [], [COMMENT, EXIF.subarray(0, 0)]],
  ['the start, with no other segment', [], []],
  ['EXIF, before fill bytes', [FILL, JFIF, FILL, EXIF], [FILL, COMMENT]],
])('new XMP goes after %s, with room for edits', async (_place, before, after) => {
  const written = await newPhotoOf(jpegFormat, jpegOf(...before, ...after), { packet: NEW });
  const expected = jpegOf(...before, roomyXmpSegment(NEW), ...after);
  expectBytes(written, expected);
});

test('a longer packet takes the place of the old one, wherever it was', async () => {
  const written = await newPhotoOf(jpegFormat, jpegOf(COMMENT, xmpSegment(OLD), EXIF), {
    packet: NEW,
  });
  expectBytes(written, jpegOf(COMMENT, roomyXmpSegment(NEW), EXIF));
});

test('a packet that fits in the old one’s room keeps its length, so nothing moves', async () => {
  const photo = jpegOf(JFIF, xmpSegment(lightroomPacket('', 100)), COMMENT);
  const packet = lightroomPacket(' xmp:Rating="4"', 100);
  const written = await newPhotoOf(jpegFormat, photo, { packet });
  expect(written).toHaveLength(photo.length);
  const xmpEnd = photo.indexOf(COMMENT);
  expectBytes(written.subarray(xmpEnd), photo.subarray(xmpEnd));
  await expect(xmpIn(jpegFormat, written)).resolves.toContain(' xmp:Rating="4"/>');
});

test('zero bytes an app padded the packet with stay where they are', async () => {
  const padded = `${lightroomPacket(' xmp:Rating="1"', 50)}\0\0\0`;
  const photo = jpegOf(xmpSegment(padded));
  const packet = lightroomPacket(' xmp:Rating="2"', 50);
  await expect(xmpIn(jpegFormat, photo)).resolves.toBe(padded.slice(0, -3));
  const written = await newPhotoOf(jpegFormat, photo, { packet });
  expectBytes(written, jpegOf(xmpSegment(`${packet}\0\0\0`)));
});

/** A packet of about `bytes` bytes, in a property other than the tags. */
function packetOfSize(bytes: number): string {
  return packetWith(`xmp:Label='${'x'.repeat(bytes - packetWith("xmp:Label=''").length)}'`);
}

test('a long packet gets the room one segment has left, and one too long for it is refused', async () => {
  const written = await newPhotoOf(jpegFormat, jpegOf(JFIF), { packet: packetOfSize(64_000) });
  const xmp = written.subarray(2 + JFIF.length);
  // 65,502 bytes is the most the specification allows, after 29 bytes of name.
  expect(xmp.readUInt16BE(2)).toBe(2 + 29 + 65_502);
  await expect(xmpIn(jpegFormat, written)).resolves.toContain('x'.repeat(63_000));
  await expect(
    newPhotoOf(jpegFormat, jpegOf(JFIF), { packet: packetOfSize(65_600) }),
  ).rejects.toThrow('too long');
});

test('ratings and keywords Windows wrote in EXIF go, and the photo keeps its length', async () => {
  const tags = [0x01_0f, EXIF_RATING, EXIF_RATING_PERCENT, EXIF_KEYWORDS, 0x01_10];
  const photo = jpegOf(JFIF, exifSegment(tags), COMMENT);
  const written = await newPhotoOf(jpegFormat, photo, {
    exifTagsToRemove: new Set([EXIF_RATING, EXIF_RATING_PERCENT, EXIF_KEYWORDS]),
  });
  expect(written).toHaveLength(photo.length);
  const exif = written.subarray(2 + JFIF.length + '????Exif\0\0'.length);
  expect(readFirstDirectoryTags(exif)).toEqual(new Set([0x01_0f, 0x01_10]));
  const end = 2 + JFIF.length + exifSegment(tags).length;
  expect(written.subarray(end).equals(photo.subarray(end))).toBe(true);
});

test('extended XMP, such as a depth map, stays as it is', async () => {
  const depthMap = extendedXmpSegments(`<rdf:RDF>${'depth'.repeat(100)}</rdf:RDF>`);
  const written = await newPhotoOf(jpegFormat, jpegOf(xmpSegment(OLD), ...depthMap), {
    packet: NEW,
  });
  expectBytes(written, jpegOf(roomyXmpSegment(NEW), ...depthMap));
});

test('a second write over the first is in the room it left', async () => {
  const changes = { keywords: ['Tom & Ann <3', '海辺'], rating: 4 as const };
  const first = await newPhotoOf(jpegFormat, jpegOf(JFIF, EXIF), {
    packet: withXmpTags(OLD, changes),
  });
  const packet = await xmpIn(jpegFormat, first);
  const second = await newPhotoOf(jpegFormat, first, {
    packet: withXmpTags(packet ?? '', { keywords: ['one', 'two', 'three'], rating: 5 }),
  });
  expect(second).toHaveLength(first.length);
  const third = await newPhotoOf(jpegFormat, second, {
    packet: withXmpTags((await xmpIn(jpegFormat, second)) ?? '', changes),
  });
  expectBytes(third, first);
});

test('a JPEG with nothing to write stays as it is', async () => {
  const photo = jpegOf(JFIF, EXIF);
  await expect(xmpIn(jpegFormat, photo)).resolves.toBeNull();
  expect((await newPhotoOf(jpegFormat, photo, {})).equals(photo)).toBe(true);
});

const RATED = "<rdf:RDF xmlns:xmp='http://ns.adobe.com/xap/1.0/' xmp:Rating='2'></rdf:RDF>";
const [FIRST_PIECE = Buffer.alloc(0), LAST_PIECE = Buffer.alloc(0)] = extendedXmpSegments(RATED);
const [OTHER_PIECE = Buffer.alloc(0)] = extendedXmpSegments(`${RATED} `);

test.each([
  ['holds two XMP packets', jpegOf(xmpSegment(OLD), xmpSegment(NEW))],
  ['holds something else as XMP', jpegOf(xmpSegment('not a packet'))],
  ['holds XMP under another name', jpegOf(segment(0xe1, 'http://ns.adobe.com/x'))],
  ['holds a rating in extended XMP', jpegOf(xmpSegment(OLD), FIRST_PIECE, LAST_PIECE)],
  ['misses a piece of extended XMP', jpegOf(xmpSegment(OLD), FIRST_PIECE)],
  ['mixes extended XMP of two packets', jpegOf(xmpSegment(OLD), OTHER_PIECE, LAST_PIECE)],
  ['isn’t a JPEG', Buffer.from('GIF89a')],
])('a photo that %s is refused', async (_problem, photo) => {
  await expect(xmpIn(jpegFormat, photo)).rejects.toThrow(/JPEG|XMP/u);
  await expect(newPhotoOf(jpegFormat, photo, { packet: NEW })).rejects.toThrow(/JPEG|XMP/u);
});

test.each([
  ['the wrong name', segment(0xe1, 'Exif\0\u0001II*\0')],
  ['bytes before its name', segment(0xe1, 'abExif\0\0II*\0')],
  ['no directory', segment(0xe1, 'Exif\0\0II*\0')],
])('a tag isn’t taken out of EXIF with %s', async (_problem, exif) => {
  await expect(
    newPhotoOf(jpegFormat, jpegOf(exif), { exifTagsToRemove: new Set([EXIF_RATING]) }),
  ).rejects.toThrow('EXIF');
});
