import { jpegFormat } from '#photos/jpeg/jpeg-format';
import { expectBytes, JFIF, jpegOf, segment, xmpSegment } from '../../__tests__/jpeg-files.ts';
import { newPhotoOf, packetWith } from '../../__tests__/photo-changes.ts';
import { expect, test } from 'vitest';

// Data after a JPEG's image, and what points at it, which has to be right once the image before it
// is longer. Each test follows the pointers in the new photo, as a reader would.

const PACKET = packetWith("xmp:Rating='5'");
/** XMP with no room for that packet. */
const SHORT_XMP = xmpSegment(packetWith(''));
/** A second image, as a preview or an HDR photo's map is. */
const SECOND_IMAGE = jpegOf(segment(0xfe, 'second'));
const VIDEO = Buffer.from('\0\0\0\u0018ftypmp42 a video');

/** `values`, in 4 bytes each. */
function longs(isLittleEndian: boolean, ...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  for (const [index, value] of values.entries()) {
    if (isLittleEndian) {
      bytes.writeUInt32LE(value, index * 4);
    } else {
      bytes.writeUInt32BE(value, index * 4);
    }
  }
  return bytes;
}

/** A TIFF directory's entry for `tag`: `count` values of `type`, found at `value`. */
function entry(isLittleEndian: boolean, tag: number, type: number, count: number, value: number) {
  const start = Buffer.alloc(4);
  if (isLittleEndian) {
    start.writeUInt16LE(tag, 0);
    start.writeUInt16LE(type, 2);
  } else {
    start.writeUInt16BE(tag, 0);
    start.writeUInt16BE(type, 2);
  }
  return Buffer.concat([start, longs(isLittleEndian, count, value)]);
}

/** TIFF data with one directory of one entry, then `rest`, which starts 26 bytes in. */
function tiff(isLittleEndian: boolean, only: Buffer, rest: Buffer): Buffer {
  const header = isLittleEndian ? [0x49, 0x49, 42, 0] : [0x4d, 0x4d, 0, 42];
  const count = isLittleEndian ? [1, 0] : [0, 1];
  return Buffer.concat([
    Buffer.from(header),
    longs(isLittleEndian, 8),
    Buffer.from(count),
    only,
    longs(isLittleEndian, 0),
    rest,
  ]);
}
const REST_AT = 26;

/** A list of images: the first `firstSize` bytes long, the second at `secondStart` of the list. */
function imageList(isLittleEndian: boolean, firstSize: number, secondStart: number): Buffer {
  // Each image's kind, size and start, and the images that depend on it.
  const first = longs(isLittleEndian, 0x03_00_00, firstSize, 0, 0);
  const second = longs(isLittleEndian, 0x05_00_00, SECOND_IMAGE.length, secondStart, 0);
  const images = Buffer.concat([first, second]);
  const list = tiff(isLittleEndian, entry(isLittleEndian, 0xb0_02, 7, 32, REST_AT), images);
  return segment(0xe2, Buffer.concat([Buffer.from('MPF\0'), list]));
}

/** Where the list's own counting starts, and its first image's size and second's start. */
function readImageList(photo: Buffer, isLittleEndian: boolean) {
  const base = photo.indexOf('MPF\0') + 4;
  const read = (at: number) =>
    isLittleEndian ? photo.readUInt32LE(base + at) : photo.readUInt32BE(base + at);
  return { firstSize: read(REST_AT + 4), secondStart: base + read(REST_AT + 24) };
}

test.each([
  ['before its list of images, in big-endian order', false, true],
  ['before its list of images, in little-endian order', true, true],
  ['after its list of images', false, false],
])('a photo’s second image is found with new XMP %s', async (_place, isLittleEndian, isBefore) => {
  const photoWith = (firstSize: number, secondStart: number) => {
    const list = imageList(isLittleEndian, firstSize, secondStart);
    return jpegOf(JFIF, ...(isBefore ? [SHORT_XMP, list] : [list, SHORT_XMP]));
  };
  const unlisted = photoWith(0, 0);
  const { length } = unlisted;
  const base = unlisted.indexOf('MPF\0') + 4;
  const photo = Buffer.concat([photoWith(length, length - base), SECOND_IMAGE]);
  expect(readImageList(photo, isLittleEndian)).toEqual({ firstSize: length, secondStart: length });

  const written = await newPhotoOf(jpegFormat, photo, { packet: PACKET });
  expect(written.length).toBeGreaterThan(photo.length);
  const { firstSize, secondStart } = readImageList(written, isLittleEndian);
  expectBytes(written.subarray(secondStart), SECOND_IMAGE);
  expect(firstSize).toBe(secondStart);
});

test('a list of images that can’t be right is refused', async () => {
  const unreadable = segment(0xe2, 'MPF\0junk');
  const cutShort = imageList(true, 1, 1).subarray(0, 60);
  cutShort.writeUInt16BE(cutShort.length - 2, 2);
  for (const list of [
    unreadable,
    cutShort,
    imageList(true, 100, 4),
    imageList(true, 1, 2 ** 32 - 1),
  ]) {
    const photo = jpegOf(list, SHORT_XMP);
    await expect(newPhotoOf(jpegFormat, photo, { packet: PACKET })).rejects.toThrow('list');
  }
});

test('a motion photo’s video stays at the end of the file, from which its XMP counts', async () => {
  const written = await newPhotoOf(jpegFormat, Buffer.concat([jpegOf(JFIF), VIDEO]), {
    packet: PACKET,
  });
  expectBytes(written.subarray(-VIDEO.length), VIDEO);
});

/** Samsung's data for a motion photo: one part named `MotionPhoto_Data`, and the directory. */
function samsungData(part: Buffer): Buffer {
  const name = Buffer.from('MotionPhoto_Data');
  const data = Buffer.concat([
    Buffer.from([0, 0, 0x30, 0x0a]),
    longs(true, name.length),
    name,
    part,
  ]);
  const directory = Buffer.concat([
    Buffer.from('SEFH'),
    longs(true, 106, 1),
    Buffer.from([0, 0, 0x30, 0x0a]),
    longs(true, data.length, data.length),
  ]);
  return Buffer.concat([data, directory, longs(true, directory.length), Buffer.from('SEFT')]);
}

function videoPointer(start: number): Buffer {
  return Buffer.concat([Buffer.from('mpv2'), longs(false, start, VIDEO.length)]);
}

test('Samsung’s pointer at a motion photo’s video follows it', async () => {
  const image = jpegOf(JFIF);
  const photo = Buffer.concat([image, VIDEO, samsungData(videoPointer(image.length))]);
  const written = await newPhotoOf(jpegFormat, photo, { packet: PACKET });
  const start = written.readUInt32BE(written.indexOf('mpv2') + 4);
  expectBytes(written.subarray(start, start + VIDEO.length), VIDEO);
});

test('Samsung’s data that holds the video itself stays as it is', async () => {
  const data = samsungData(VIDEO);
  const written = await newPhotoOf(jpegFormat, Buffer.concat([jpegOf(JFIF), data]), {
    packet: PACKET,
  });
  expectBytes(written.subarray(-data.length), data);
});

const UNKNOWN_POINTER = Buffer.from('mpv3 pointer');

test.each([
  ['Samsung’s data pointing at no video', samsungData(videoPointer(4))],
  ['Samsung’s data in an unknown form', samsungData(UNKNOWN_POINTER)],
  ['Samsung’s data cut short', Buffer.from('\0\0\0\u0001SEFT')],
  ['Samsung’s data without its directory', Buffer.from('not a directory\u000F\0\0\0SEFT')],
  ['Samsung’s sound', Buffer.from('soundQDIOBS')],
  ['AFCP, an old format of news agencies', Buffer.from('AXS!00000000')],
])('a photo that ends with %s is refused', async (_problem, ending) => {
  const photo = Buffer.concat([jpegOf(JFIF), ending]);
  await expect(newPhotoOf(jpegFormat, photo, { packet: PACKET })).rejects.toThrow('JPEG');
});

/** EXIF whose only tag points at a directory whose only tag is the camera's `notes`. */
function exifWithNotes(notes: string): Buffer {
  const inner = Buffer.concat([
    Buffer.from([1, 0]),
    entry(true, 0x92_7c, 7, notes.length, REST_AT + 18),
    longs(true, 0),
    Buffer.from(notes),
  ]);
  const exif = tiff(true, entry(true, 0x87_69, 4, 1, REST_AT), inner);
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exif]));
}

/** Fewer than the bytes of any photo here from its image to its end. */
const IMAGE_BYTES = 2000;

test('a camera’s notes that may point past the image are refused with data there', async () => {
  const sony = jpegOf(exifWithNotes('SONY DSC \0\0\0'));
  const withPreview = Buffer.concat([sony, SECOND_IMAGE]);
  await expect(newPhotoOf(jpegFormat, withPreview, { packet: PACKET })).rejects.toThrow('notes');
  // With nothing after the image, or nothing moved, there is no pointer to break.
  const written = await newPhotoOf(jpegFormat, sony, { packet: PACKET });
  expectBytes(written.subarray(-IMAGE_BYTES), sony.subarray(-IMAGE_BYTES));
  expect((await newPhotoOf(jpegFormat, withPreview, {})).equals(withPreview)).toBe(true);
});

test('an iPhone’s notes point at nothing past the image', async () => {
  const photo = Buffer.concat([jpegOf(exifWithNotes('Apple iOS\0\0\u0001MM')), SECOND_IMAGE]);
  const written = await newPhotoOf(jpegFormat, photo, { packet: PACKET });
  expectBytes(written.subarray(-SECOND_IMAGE.length), SECOND_IMAGE);
});
