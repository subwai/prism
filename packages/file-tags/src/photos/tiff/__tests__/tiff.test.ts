import type { NewPhotoMetadata } from '#photos/photo-format';
import { EXIF_KEYWORDS, EXIF_RATING, EXIF_RATING_PERCENT } from '#photos/tiff-ifd';
import { tiffFormat } from '#photos/tiff/tiff';
import { WindowedFile } from '#windowed-file';
import { emptyPacket } from '#xmp-packet';
import { withXmpTags } from '#xmp-tags';
import { MemoryFile } from '../../../__tests__/files.ts';
import { newPhotoOf, packetWith, xmpIn } from '../../__tests__/photo-changes.ts';
import {
  ASCII,
  BYTE,
  firstDirectoryOf,
  LONG,
  MAKE,
  pagesIn,
  PIXELS,
  SHORT,
  SUB_DIRECTORIES,
  type Tag,
  tagsIn,
  tiffOf,
  XMP,
} from './tiff-files.ts';
import { expect, test } from 'vitest';

const OLD = packetWith("xmp:Rating='2'");
const LONGER = packetWith("xmp:Rating='5' xmp:Label='a longer packet than the old one'");

const COMPRESSION = 0x01_03;
const PHOTOMETRIC = 0x01_06;
const IPTC = 0x83_bb;
const PHOTOSHOP = 0x86_49;
const DNG_VERSION = 0xc6_12;

const camera: Tag = [MAKE, ASCII, 'Hasselblad\0'];
const windowsRating: Tag = [EXIF_RATING, SHORT, [3]];
const windowsPercent: Tag = [EXIF_RATING_PERCENT, SHORT, [50]];
const windowsKeywords: Tag = [EXIF_KEYWORDS, BYTE, Buffer.from('beach\0', 'utf16le')];
const xmp = (packet: string): Tag => [XMP, BYTE, packet];

/** A document of three pages, of which the first holds a camera's name. */
const DOCUMENT: Tag[][] = [[camera], [[MAKE, ASCII, 'page two\0']], [[MAKE, ASCII, 'three\0']]];

function newTiffOf(tiff: Buffer, metadata: Partial<NewPhotoMetadata>) {
  return newPhotoOf(tiffFormat, tiff, metadata);
}

/** `tiff` without the four bytes of its header that say where the first directory is. */
function apartFromPointer(tiff: Buffer): Buffer {
  return Buffer.concat([tiff.subarray(0, 4), tiff.subarray(8)]);
}

test.each(['II', 'MM'] as const)(
  'XMP is added to an %s TIFF at its end, and nothing in it moves',
  async (order) => {
    const photo = tiffOf(DOCUMENT, order);
    await expect(xmpIn(tiffFormat, photo)).resolves.toBeNull();
    const written = await newTiffOf(photo, { packet: LONGER });
    const old = apartFromPointer(written.subarray(0, photo.length));
    expect(old.equals(apartFromPointer(photo))).toBe(true);
    const [first, ...later] = pagesIn(written);
    const [oldFirst, ...oldLater] = pagesIn(photo);
    expect(later).toEqual(oldLater);
    expect(tagsIn(written)[0]).toEqual([MAKE, 0x01_11, XMP]);
    first?.delete(XMP);
    expect(first).toEqual(oldFirst);
    await expect(xmpIn(tiffFormat, written)).resolves.toContain("xmp:Rating='5'");
  },
);

test('a new directory is on an even offset, whatever the length of the file', async () => {
  const photo = Buffer.concat([tiffOf(DOCUMENT), Buffer.from('odd')]);
  const written = await newTiffOf(photo, { packet: OLD });
  expect(photo.length % 2).toBe(1);
  expect(firstDirectoryOf(written)).toBe(photo.length + 1);
  // What came after the image is kept.
  expect(written.toString('latin1', photo.length - 3, photo.length)).toBe('odd');
  expect(pagesIn(written)).toHaveLength(3);
});

test('text about the photo goes beside a new directory, and long or unknown values stay', async () => {
  const description: Tag = [0x01_0e, ASCII, 'x'.repeat(5000)];
  const unknown: Tag = [0xc0_00, 7, 'may hold offsets'];
  const photo = tiffOf([[description, camera, unknown]]);
  const written = await newTiffOf(photo, { packet: OLD });
  const added = written.subarray(photo.length);
  expect(added.includes('Hasselblad')).toBe(true);
  expect(added.includes('xxxx')).toBe(false);
  expect(added.includes('may hold offsets')).toBe(false);
  expect(pagesIn(written)[0]?.get(0x01_0e)).toHaveLength(5000);
});

test('XMP that fits takes the place of the old, and changes nothing else', async () => {
  const photo = tiffOf([[camera, xmp(LONGER)], [camera]]);
  const written = await newTiffOf(photo, { packet: OLD });
  expect(written).toHaveLength(photo.length);
  const start = photo.indexOf(LONGER);
  const end = start + Buffer.byteLength(LONGER);
  expect(written.subarray(0, start).equals(photo.subarray(0, start))).toBe(true);
  expect(written.subarray(end).equals(photo.subarray(end))).toBe(true);
  await expect(xmpIn(tiffFormat, written)).resolves.toContain("xmp:Rating='2'");
});

test('the zero bytes after a packet are left alone, as they may not be its own', async () => {
  const photo = tiffOf([[xmp(`${OLD}${'\0'.repeat(500)}`)]]);
  const written = await newTiffOf(photo, { packet: LONGER });
  expect(written.length).toBeGreaterThan(photo.length);
  expect(apartFromPointer(written.subarray(0, photo.length))).toEqual(apartFromPointer(photo));
});

test('longer XMP goes at the end once, and has room for the next change', async () => {
  const photo = tiffOf([[camera, xmp(OLD)], [camera]]);
  const longer = await newTiffOf(photo, { packet: LONGER });
  expect(longer.length).toBeGreaterThan(photo.length);
  expect(tagsIn(longer)[0]).toEqual([MAKE, 0x01_11, XMP]);
  const keywords = ['Tom & Ann', 'a < b', '海辺'];
  const tagged = withXmpTags((await xmpIn(tiffFormat, longer)) ?? emptyPacket(), { keywords });
  const again = await newTiffOf(longer, { packet: tagged });
  expect(again).toHaveLength(longer.length);
  await expect(xmpIn(tiffFormat, again)).resolves.toContain('<rdf:li>Tom &amp; Ann</rdf:li>');
  expect(pagesIn(again)).toHaveLength(2);
});

test.each(['II', 'MM'] as const)(
  'Windows’ rating and keywords are taken out of an %s TIFF, and its other tags kept',
  async (order) => {
    const tags = [camera, windowsRating, windowsPercent, windowsKeywords];
    const exifTagsToRemove = new Set([EXIF_RATING, EXIF_RATING_PERCENT, EXIF_KEYWORDS]);
    const left = tagsIn(tiffOf([[camera], [camera]], order));
    const photo = tiffOf([tags, [camera]], order);
    // With no XMP to write, the directory is edited where it is.
    const inPlace = await newTiffOf(photo, { exifTagsToRemove });
    expect(inPlace).toHaveLength(photo.length);
    expect(tagsIn(inPlace)).toEqual(left);
    // So it is beside XMP that fits.
    const withXmp = tiffOf([[camera, xmp(LONGER), ...tags.slice(1)], [camera]], order);
    const both = await newTiffOf(withXmp, { exifTagsToRemove, packet: OLD });
    expect(both).toHaveLength(withXmp.length);
    expect(tagsIn(both)[0]).toEqual([MAKE, 0x01_11, XMP]);
    // And a new directory never gets them.
    const added = await newTiffOf(photo, { exifTagsToRemove, packet: OLD });
    expect(tagsIn(added)[0]).toEqual([MAKE, 0x01_11, XMP]);
  },
);

test('a TIFF with nothing to change stays as it is', async () => {
  const photo = tiffOf(DOCUMENT);
  const exifTagsToRemove = new Set([EXIF_RATING]);
  expect((await newTiffOf(photo, { exifTagsToRemove })).equals(photo)).toBe(true);
});

const IPTC_CAPTION = Buffer.from('\u001C\u0002\u0078\0\u0005beach', 'latin1');
const IPTC_KEYWORD = Buffer.from('\u001C\u0002\u0019\0\u0005beach', 'latin1');

test('new keywords are refused where IPTC has some, and other changes are not', async () => {
  const swapped = Buffer.concat([IPTC_KEYWORD, Buffer.alloc(2)]).swap32();
  const photos = [
    tiffOf([[[IPTC, 7, IPTC_KEYWORD]]]),
    tiffOf([[[IPTC, LONG, swapped]]]),
    tiffOf([[[PHOTOSHOP, BYTE, Buffer.concat([Buffer.from('8BIM\u0004\u0004'), IPTC_KEYWORD])]]]),
  ];
  for (const photo of photos) {
    await expect(newTiffOf(photo, { packet: OLD, replacesKeywords: true })).rejects.toThrow(
      'keywords in',
    );
    const rated = await newTiffOf(photo, { packet: OLD });
    const [before] = pagesIn(photo);
    const [after] = pagesIn(rated);
    after?.delete(XMP);
    expect(after).toEqual(before);
  }
  const captioned = tiffOf([[[IPTC, 7, IPTC_CAPTION]]]);
  const tagged = await newTiffOf(captioned, { packet: OLD, replacesKeywords: true });
  expect(pagesIn(tagged)[0]?.get(IPTC)?.equals(IPTC_CAPTION)).toBe(true);
});

const bigTiff = tiffOf(DOCUMENT);
bigTiff[2] = 43;
const oneTag = tiffOf([[]]);
const emptyDirectory = Buffer.from(oneTag);
emptyDirectory.writeUInt16LE(0, firstDirectoryOf(oneTag));
const pointsInHeader = Buffer.from(oneTag);
pointsInHeader.writeUInt32LE(4, 4);
/** A page whose next page is the page itself. */
const circular = Buffer.from(oneTag);
circular.writeUInt32LE(firstDirectoryOf(oneTag), circular.length - 4);
/** XMP said to be longer than the file. */
const outside = tiffOf([[xmp(OLD)]]);
outside.writeUInt32LE(100_000, outside.length - 4 - 12 + 4);

/** A raw image in another version of the first page's image, as NEF and ARW files hold it. */
function tiffWithRawVersion(): Buffer {
  const versions = tiffOf([[[PHOTOMETRIC, SHORT, [32_803]]]]);
  const raw = versions.subarray(firstDirectoryOf(versions));
  const start = tiffOf([[[SUB_DIRECTORIES, LONG, [0]]]]).length;
  return Buffer.concat([tiffOf([[[SUB_DIRECTORIES, LONG, [start]]]]), raw]);
}

/** Canon's CR2 has its signature right after the header. */
const canonRaw = Buffer.from(oneTag);
canonRaw.write('CR\u0002\0', 8, 'latin1');

test.each([
  ['isn’t a TIFF', Buffer.from('GIF89a, not a TIFF'), 'isn’t a TIFF'],
  ['is empty', Buffer.alloc(0), 'isn’t a TIFF'],
  ['is a BigTIFF', bigTiff, 'isn’t a TIFF'],
  ['ends in its first directory', oneTag.subarray(0, -2), 'damaged'],
  ['ends in a later one', tiffOf(DOCUMENT).subarray(0, -2), 'damaged'],
  ['has an empty directory', emptyDirectory, 'damaged'],
  ['has a directory in its header', pointsInHeader, 'damaged'],
  ['has pages that go round', circular, 'circle'],
  ['has too many pages', tiffOf(Array.from({ length: 1001 }, () => [])), 'too many pages'],
  ['has tags out of order', tiffOf([[xmp(OLD), camera]]), 'order'],
  ['has two XMP packets', tiffOf([[xmp(OLD), xmp(LONGER)]]), 'twice'],
  ['has XMP outside the file', outside, 'outside the file'],
  ['has XMP kept as text', tiffOf([[[XMP, ASCII, OLD]]]), 'as bytes'],
  ['has XMP that isn’t a packet', tiffOf([[xmp('something else')]]), 'isn’t a packet'],
  ['has XMP too short to be one', tiffOf([[xmp('no')]]), 'isn’t a packet'],
  ['is a DNG', tiffOf([[[DNG_VERSION, BYTE, [1, 4, 0, 0]]]]), 'raw'],
  ['is a CR2', canonRaw, 'raw'],
  ['is compressed as a NEF', tiffOf([[[COMPRESSION, SHORT, [34_713]]]]), 'raw'],
  ['holds a raw image', tiffWithRawVersion(), 'raw'],
])('a file that %s is refused', async (_problem, photo, reason) => {
  // Its XMP is always read before a new photo is planned, and either may refuse it.
  const readAndPlan = async () => {
    await xmpIn(tiffFormat, photo);
    await newTiffOf(photo, { packet: LONGER });
  };
  await expect(readAndPlan()).rejects.toThrow(reason);
});

test('a file that would grow past 4 GB is refused', async () => {
  const file = new WindowedFile(new MemoryFile(tiffOf(DOCUMENT)), 2 ** 32 - 1000);
  const metadata = { exifTagsToRemove: new Set<number>(), packet: OLD, replacesKeywords: false };
  await expect(tiffFormat.planNewPhoto(file, metadata)).rejects.toThrow('4 GB');
});

test('a large image is never read, only the ends of the file', async () => {
  const page = tiffOf([[camera, xmp(OLD)]]);
  // The same file with a gap of 100 MB between its image and the rest, which is made up on reading.
  const gap = 100_000_000;
  const imageEnd = 8 + PIXELS.length;
  const directory = firstDirectoryOf(page);
  const rest = Buffer.from(page.subarray(imageEnd));
  for (const entry of [0, 2]) {
    const pointer = directory - imageEnd + 2 + entry * 12 + 8;
    rest.writeUInt32LE(rest.readUInt32LE(pointer) + gap, pointer);
  }
  const start = Buffer.from(page.subarray(0, imageEnd));
  start.writeUInt32LE(directory + gap, 4);
  const reads: number[] = [];
  const handle = new MemoryFile(Buffer.alloc(0));
  handle.read = (buffer, offset, length, position) => {
    reads.push(length);
    buffer.fill(0, offset, offset + length);
    if (position === 0) {
      start.copy(buffer, offset);
    } else {
      rest.copy(buffer, offset, position - imageEnd - gap);
    }
    return Promise.resolve({ bytesRead: length });
  };
  const file = new WindowedFile(handle, page.length + gap);
  await expect(tiffFormat.readXmp(file)).resolves.toBe(OLD);
  // The header, the directory, which comes last here, and the packet before it.
  expect(reads).toHaveLength(3);
  expect(Math.max(...reads)).toBeLessThanOrEqual(64 * 1024);
});
