import { encodeBox, encodeFreeBox } from '#iso-bmff';
import { heifFormat } from '#photos/heif/heif';
import { EXIF_KEYWORDS, EXIF_RATING, readFirstDirectoryTags } from '#photos/tiff-ifd';
import { WindowedFile } from '#windowed-file';
import { FRAMES, MemoryFile } from '../../../__tests__/files.ts';
import { newPhotoOf, xmpIn } from '../../__tests__/photo-changes.ts';
import {
  contentsOf,
  DEPTH_MAP,
  EXIF,
  exifItem,
  heifOf,
  IMAGES,
  NEW,
  numberIn,
  OLD,
  PHOTO,
  type TestItem,
  type TestLayout,
  TILES,
  topLevelTypes,
  versionedBox,
  xmpItem,
} from './heif-files.ts';
import { expect, test } from 'vitest';

/** Checks that every item of `before` but those in `changed` has the same bytes in `after`. */
function expectSameItems(before: Buffer, after: Buffer, changed: number[] = []) {
  const contents = contentsOf(after);
  for (const [id, content] of contentsOf(before)) {
    if (!changed.includes(id)) {
      expect(contents.get(id)?.equals(content)).toBe(true);
    }
  }
}

/**
 * Checks that a photo laid out as `layout`, whose own XMP, if any, is item 6, takes new XMP twice,
 * and that every other item keeps its bytes each time.
 */
async function expectSafeWrites(layout: TestLayout) {
  const photo = heifOf(layout);
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expectSameItems(photo, written, [6]);
  await expect(xmpIn(heifFormat, written)).resolves.toBe(NEW);
  expect(written.includes(OLD)).toBe(false);
  // A second write is over this package's own output, and replaces its XMP where it is.
  const again = await newPhotoOf(heifFormat, written, { packet: OLD });
  expectSameItems(photo, again, [6]);
  await expect(xmpIn(heifFormat, again)).resolves.toBe(OLD);
  expect(again).toHaveLength(written.length - NEW.length + OLD.length);
  expect(again.includes(NEW)).toBe(false);
}

const LAYOUTS: [string, Omit<TestLayout, 'items'>][] = [
  ['version 0', { version: 0 }],
  ['version 1', { version: 1 }],
  ['version 2', { version: 2 }],
  ['8-byte offsets and lengths', { sizes: '8800' }],
  ['a base for each item', { sizes: '4440' }],
  ['only a base, and no offsets', { sizes: '0480' }],
  ['an index for each extent', { sizes: '4444', version: 2 }],
  ['numbers for more than 65,535 items', { hasLongIds: true, version: 2 }],
  ['a free box after meta', { beforeImage: [encodeFreeBox(4000)] }],
  ['its image before meta', { isImageFirst: true }],
  ['a motion photo’s video at its end', { afterImage: [encodeBox('mpvd', FRAMES)] }],
];

test.each(LAYOUTS)('a photo with %s takes new XMP', async (_layout, layout) => {
  await expectSafeWrites({ ...layout, items: IMAGES });
  await expectSafeWrites({ ...layout, items: [...IMAGES, xmpItem(OLD)] });
});

test('items in several extents, or in the idat box, keep their bytes', async () => {
  const items = [
    { ...PHOTO, isInIdat: true },
    ...TILES.map((tile) => ({ ...tile, extents: 3 })),
    { ...EXIF, extents: 2 },
  ];
  await expectSafeWrites({ items });
  await expectSafeWrites({ items: [...items, xmpItem(OLD, { extents: 4 })] });
  await expectSafeWrites({ items: [...items, xmpItem(OLD, { isInIdat: true })] });
});

test('item numbers over 65,535 are kept and added to', async () => {
  const items = [PHOTO, { ...DEPTH_MAP, id: 70_000 }];
  const photo = heifOf({ hasLongIds: true, items, version: 2 });
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expectSameItems(photo, written);
  expect(contentsOf(written).get(70_001)?.toString()).toBe(NEW);
  // The boxes of a photo with short numbers have no room for a longer one.
  const full = heifOf({ items: [PHOTO, { ...DEPTH_MAP, id: 65_535 }] });
  await expect(newPhotoOf(heifFormat, full, { packet: NEW })).rejects.toThrow('no room');
});

test('new XMP goes right after meta, and everything else is copied', async () => {
  const video = encodeBox('mpvd', FRAMES);
  const photo = heifOf({ afterImage: [video], items: IMAGES });
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expect(topLevelTypes(written)).toEqual(['ftyp', 'meta', 'mdat', 'mdat', 'mpvd']);
  // A phone finds the video by counting back from the end.
  expect(written.subarray(-video.length).equals(video)).toBe(true);
});

test('a photo with no reference to anything gets a box for them', async () => {
  await expectSafeWrites({ items: [{ ...PHOTO, id: 1 }, ...TILES] });
  await expectSafeWrites({ hasLongIds: true, items: [PHOTO, ...TILES], version: 2 });
});

test('new XMP also describes the HDR image made from the photo', async () => {
  const hdr: TestItem = { content: Buffer.from('curve'), describes: [1, 4], id: 7, type: 'tmap' };
  const photo = heifOf({ items: [...IMAGES, hdr] });
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expectSameItems(photo, written);
  // From item 8 to two items, 1 and 7.
  const reference = encodeBox('cdsc', Buffer.from([0, 8, 0, 2, 0, 1, 0, 7]));
  expect(written.includes(reference)).toBe(true);
});

test('a new item doesn’t take the number of a group of items', async () => {
  const group = versionedBox('altr', 0, numberIn(6, 4), numberIn(1, 4), numberIn(1, 4));
  const photo = heifOf({ inMeta: [encodeBox('grpl', group)], items: IMAGES });
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expect([...contentsOf(written).keys()]).toEqual([1, 2, 3, 4, 5, 7]);
});

test('XMP of a depth map is not the photo’s, and stays as it is', async () => {
  const depthXmp = xmpItem(OLD, { describes: [4], id: 8 });
  const photo = heifOf({ items: [...IMAGES, depthXmp] });
  await expect(xmpIn(heifFormat, photo)).resolves.toBeNull();
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expectSameItems(photo, written);
  await expect(xmpIn(heifFormat, written)).resolves.toBe(NEW);
});

test('an XMP item ExifTool emptied is no XMP, and takes a new packet', async () => {
  const photo = heifOf({ items: [...IMAGES, xmpItem('')] });
  await expect(xmpIn(heifFormat, photo)).resolves.toBeNull();
  await expectSafeWrites({ items: [...IMAGES, xmpItem('')] });
});

test.each<[string, Partial<TestItem>]>([
  ['one run', {}],
  ['several extents', { extents: 3 }],
  ['the idat box', { isInIdat: true }],
])('Windows’ rating is taken out of EXIF in %s', async (_place, item) => {
  const exif = { ...exifItem([0x01_0f, EXIF_RATING, 0x01_10, EXIF_KEYWORDS]), ...item };
  const photo = heifOf({ items: [PHOTO, ...TILES, exif] });
  const exifTagsToRemove = new Set([EXIF_RATING, EXIF_KEYWORDS]);
  const cleared = await newPhotoOf(heifFormat, photo, { exifTagsToRemove });
  const rated = await newPhotoOf(heifFormat, photo, { exifTagsToRemove, packet: NEW });
  expect(cleared).toHaveLength(photo.length);
  for (const written of [cleared, rated]) {
    expectSameItems(photo, written, [5]);
    const content = contentsOf(written).get(5) ?? Buffer.alloc(0);
    expect(content).toHaveLength(exif.content.length);
    expect(readFirstDirectoryTags(content.subarray(10))).toEqual(new Set([0x01_0f, 0x01_10]));
  }
});

test('an image that runs to the end of the file moves, unless the file is cut short', async () => {
  const photo = heifOf({ items: IMAGES });
  // A size of 0 in its header, before the first item's content.
  photo.writeUInt32BE(0, photo.indexOf(PHOTO.content) - 8);
  const written = await newPhotoOf(heifFormat, photo, { packet: NEW });
  expectSameItems(photo, written);
  const cutShort = newPhotoOf(heifFormat, photo.subarray(0, -2), { packet: NEW });
  await expect(cutShort).rejects.toThrow('cut short');
});

test('a photo with nothing to change stays as it is', async () => {
  const photo = heifOf({ items: IMAGES });
  const written = await newPhotoOf(heifFormat, photo, { exifTagsToRemove: new Set([EXIF_RATING]) });
  expect(written.equals(photo)).toBe(true);
});

/** Counts the reads it takes to find the XMP of `photo`. */
async function readsToFindXmp(photo: Buffer): Promise<number> {
  const file = new MemoryFile(photo);
  let reads = 0;
  const counted = {
    read: (...args: Parameters<MemoryFile['read']>) => {
      reads += 1;
      return file.read(...args);
    },
    sync: () => file.sync(),
    write: (...args: Parameters<MemoryFile['write']>) => file.write(...args),
  };
  await heifFormat.readXmp(new WindowedFile(counted, photo.length));
  return reads;
}

test('XMP is found with one read, and one more where it is far into the file', async () => {
  const large = { ...DEPTH_MAP, content: Buffer.alloc(300_000, 7) };
  const untagged = heifOf({ items: [PHOTO, large] });
  await expect(readsToFindXmp(untagged)).resolves.toBe(1);
  const written = await newPhotoOf(heifFormat, untagged, { packet: NEW });
  await expect(readsToFindXmp(written)).resolves.toBe(1);
  const farIn = heifOf({ items: [PHOTO, large, xmpItem(OLD)] });
  await expect(readsToFindXmp(farIn)).resolves.toBe(2);
});
