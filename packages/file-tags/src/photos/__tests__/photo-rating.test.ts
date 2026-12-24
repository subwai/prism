import { planPhotoRating, writePhotoRating } from '#photos/photo-rating';
import { EXIF_RATING, EXIF_RATING_PERCENT, readFirstDirectoryTags } from '#photos/tiff-ifd';
import { RATING, RATING_PERCENT, readValue } from '#xmp-packet';
import { bytesOf, copyOfFixture, fileOf } from '../../__tests__/files.ts';
import {
  changedRangesOf,
  exifSegment,
  expectChangedOnlyIn,
  extendedXmpSegments,
  JFIF,
  jpegOf,
  lightroomPacket,
  packetOf,
  xmpSegment,
} from './jpeg-files.ts';
import { open, stat, utimes } from 'node:fs/promises';
import { expect, test } from 'vitest';

/** The file's bytes and modified time, to check what a write changed. */
async function snapshotOf(file: string) {
  return { bytes: await bytesOf(file), modifiedMs: (await stat(file)).mtimeMs };
}

test('a new rating that fits in the padding changes only the rating’s bytes', async () => {
  const file = await copyOfFixture('photo.jpg');
  const before = await snapshotOf(file);
  const { ino } = await stat(file);
  const written = await writePhotoRating(file, 5);
  const after = await snapshotOf(file);
  expect(written).toEqual({
    changedRanges: [{ length: 1, position: expect.any(Number) }],
    kind: 'in-place',
  });
  expectChangedOnlyIn(before.bytes, after.bytes, changedRangesOf(written));
  expect(readValue(await packetOf(file), RATING)).toBe('5');
  expect(after.modifiedMs).toBeGreaterThan(before.modifiedMs);
  // Written where it is: the same file, at the same length.
  expect((await stat(file)).ino).toBe(ino);
});

test('a rating is taken out and put back in the padding, keeping the length', async () => {
  const file = await copyOfFixture('photo.jpg');
  const original = await bytesOf(file);
  const removed = await writePhotoRating(file, null);
  expect(removed.kind).toBe('in-place');
  const unrated = await bytesOf(file);
  expectChangedOnlyIn(original, unrated, changedRangesOf(removed));
  expect(readValue(await packetOf(file), RATING)).toBeUndefined();
  // Adding it back as a new property uses up the room the removal left.
  const added = await writePhotoRating(file, 2);
  expect(added.kind).toBe('in-place');
  expectChangedOnlyIn(unrated, await bytesOf(file), changedRangesOf(added));
  expect(readValue(await packetOf(file), RATING)).toBe('2');
});

test('a rating the photo already has writes nothing, and keeps its modified time', async () => {
  const file = await copyOfFixture('photo.jpg');
  const before = await snapshotOf(file);
  await expect(writePhotoRating(file, 3)).resolves.toEqual({ changedRanges: [], kind: 'in-place' });
  expect(await snapshotOf(file)).toEqual(before);
});

test('a site’s mark on the rating goes, as the person’s rating replaces it', async () => {
  const packet = lightroomPacket(
    ' xmp:Rating="4" xmlns:MicrosoftPhoto="http://ns.microsoft.com/photo/1.0" MicrosoftPhoto:Rating="75"',
    100,
  );
  const file = await fileOf('site.jpg', jpegOf(JFIF, xmpSegment(packet)));
  const before = await bytesOf(file);
  const written = await writePhotoRating(file, 4);
  expectChangedOnlyIn(before, await bytesOf(file), changedRangesOf(written));
  const after = await packetOf(file);
  expect(readValue(after, RATING)).toBe('4');
  expect(readValue(after, RATING_PERCENT)).toBeUndefined();
});

test('the modified time moves forward even when the clock is behind the photo’s', async () => {
  const file = await copyOfFixture('photo.jpg');
  const ahead = new Date(Date.now() + 60_000);
  await utimes(file, ahead, ahead);
  await writePhotoRating(file, 1);
  expect((await stat(file)).mtimeMs).toBeGreaterThan(ahead.getTime());
});

/** XMP with room to spare, which a JPEG's rating would fit in were it not for the rest. */
const ROOMY_XMP = xmpSegment(lightroomPacket('', 100));
/** XMP with no whitespace left before its end. */
const FULL_PACKET = lightroomPacket('', 0).replace(/\s+<\?xpacket end/u, '<?xpacket end');
/** XMP that says it mustn't be edited in place. */
const READ_ONLY_PACKET = lightroomPacket('', 100).replace('end="w"', 'end="r"');
/** EXIF whose header has been zeroed. */
const UNREADABLE_EXIF = exifSegment([]).fill(0, 10);
/** EXIF holding the camera's make and Windows' rating. */
const RATED_EXIF = exifSegment([0x01_0f, EXIF_RATING]);
/** The rest of a packet, holding keywords. */
const EXTENDED_KEYWORDS = extendedXmpSegments(
  "<rdf:RDF xmlns:dc='http://purl.org/dc/elements/1.1/' dc:subject='beach'></rdf:RDF>",
);

test.each([
  ['no room left in its XMP', jpegOf(JFIF, xmpSegment(FULL_PACKET))],
  ['no XMP', jpegOf(JFIF)],
  ['a rating in its EXIF and no XMP', jpegOf(RATED_EXIF)],
  ['EXIF that can’t be read', jpegOf(UNREADABLE_EXIF, ROOMY_XMP)],
  ['tags in extended XMP', jpegOf(ROOMY_XMP, ...EXTENDED_KEYWORDS)],
  ['two XMP packets', jpegOf(ROOMY_XMP, ROOMY_XMP)],
  ['XMP marked not to be edited', jpegOf(xmpSegment(READ_ONLY_PACKET))],
  ['another format inside', Buffer.from('\u0089PNG\r\n\u001A\n', 'latin1')],
  ['segments that run past its end', jpegOf(JFIF).subarray(0, 10)],
])('a JPEG with %s isn’t written in place, and is left as it was', async (_case, bytes) => {
  const file = await fileOf('photo.jpg', bytes);
  const before = await snapshotOf(file);
  const written = await writePhotoRating(file, 3);
  expect(written).toEqual({ kind: 'not-in-place', reason: expect.any(String) });
  expect(await snapshotOf(file)).toEqual(before);
});

test('a rating Windows wrote in EXIF is taken out in place, along with the change in XMP', async () => {
  const tags = [0x01_0f, EXIF_RATING, EXIF_RATING_PERCENT, 0x01_10];
  const file = await fileOf('photo.jpg', jpegOf(JFIF, exifSegment(tags), ROOMY_XMP));
  const before = await bytesOf(file);
  const written = await writePhotoRating(file, 3);
  const after = await bytesOf(file);
  expect(changedRangesOf(written)).toHaveLength(2);
  expectChangedOnlyIn(before, after, changedRangesOf(written));
  const exif = after.subarray(2 + JFIF.length + '????Exif\0\0'.length);
  expect(readFirstDirectoryTags(exif)).toEqual(new Set([0x01_0f, 0x01_10]));
  expect(readValue(await packetOf(file), RATING)).toBe('3');
});

test('a rating is written in place beside extended XMP that holds none', async () => {
  const depthMap = extendedXmpSegments(`<rdf:RDF>${'depth'.repeat(100)}</rdf:RDF>`);
  const file = await fileOf('photo.jpg', jpegOf(ROOMY_XMP, ...depthMap));
  const before = await bytesOf(file);
  const written = await writePhotoRating(file, 3);
  expect(changedRangesOf(written)).toHaveLength(1);
  expectChangedOnlyIn(before, await bytesOf(file), changedRangesOf(written));
});

test('taking out a rating a JPEG has nowhere to keep changes nothing', async () => {
  const file = await fileOf('photo.jpg', jpegOf(JFIF));
  const before = await snapshotOf(file);
  await expect(writePhotoRating(file, null)).resolves.toEqual({
    changedRanges: [],
    kind: 'in-place',
  });
  expect(await snapshotOf(file)).toEqual(before);
});

test('only a JPEG’s rating is written in place, by its extension', async () => {
  const file = await fileOf('photo.png', await bytesOf(await copyOfFixture('photo.jpg')));
  const before = await snapshotOf(file);
  await expect(writePhotoRating(file, 5)).resolves.toMatchObject({ kind: 'not-in-place' });
  expect(await snapshotOf(file)).toEqual(before);
});

/** What `planPhotoRating` works out for `rating` of the photo `file`, named `name`. */
async function planFor(file: string, rating: 1 | 2 | 3 | 4 | 5 | null, name = file) {
  const handle = await open(file, 'r');
  try {
    return await planPhotoRating({ file: handle, name, rating, size: (await stat(file)).size });
  } finally {
    await handle.close();
  }
}

test('a plan names the bytes a write changes, with what is there now, and writes nothing', async () => {
  const file = await copyOfFixture('photo.jpg');
  const before = await snapshotOf(file);
  const plan = await planFor(file, 5);
  expect(await snapshotOf(file)).toEqual(before);
  const written = await writePhotoRating(file, 5);
  const after = await bytesOf(file);
  expect(plan).toEqual({
    changes: changedRangesOf(written).map(({ position, length }) => ({
      after: after.subarray(position, position + length),
      before: before.bytes.subarray(position, position + length),
      position,
    })),
    kind: 'in-place',
  });
});

test('a plan for the rating a photo already has changes nothing', async () => {
  await expect(planFor(await copyOfFixture('photo.jpg'), 3)).resolves.toEqual({
    changes: [],
    kind: 'in-place',
  });
});

test('a plan for a photo that isn’t a JPEG by its name says it needs a new file', async () => {
  const file = await copyOfFixture('photo.jpg');
  await expect(planFor(file, 5, 'photo.png')).resolves.toMatchObject({ kind: 'not-in-place' });
});
