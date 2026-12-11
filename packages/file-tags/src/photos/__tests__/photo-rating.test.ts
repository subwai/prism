import {
  type ByteRange,
  type PhotoRatingWrite,
  planPhotoRating,
  TagsError,
  writePhotoRating,
} from '#index';
import { findJpegRatingPacket } from '#photos/jpeg-xmp';
import { writePhotoRatingInPlace } from '#photos/photo-rating';
import { WindowedFile } from '#windowed-file';
import { RATING, RATING_PERCENT, readValue } from '#xmp-packet';
import { bytesOf, copyOfFixture, fileOf } from '../../__tests__/files.ts';
import {
  exifSegment,
  expectChangedOnlyIn,
  extendedXmpSegment,
  JFIF,
  jpegOf,
  lightroomPacket,
  xmpSegment,
} from './jpeg-files.ts';
import { type FileHandle, open, rename, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** The XMP packet of the JPEG `file`, as the writer finds it. */
async function packetOf(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const search = await findJpegRatingPacket(new WindowedFile(handle, (await stat(file)).size));
    if (search.kind !== 'found') {
      throw new Error(`No packet: ${search.kind}`);
    }
    return search.packet.text;
  } finally {
    await handle.close();
  }
}

/** The bytes a write changed, none if it didn't write in place. */
function changedRangesOf(write: PhotoRatingWrite): ByteRange[] {
  return write.kind === 'in-place' ? write.changedRanges : [];
}

/** The file's bytes and modified time, to check what a write changed. */
async function snapshotOf(file: string) {
  return { bytes: await bytesOf(file), modifiedMs: (await stat(file)).mtimeMs };
}

/**
 * `handle`, but with `beforeWrite` run before its first write and `afterFirstRead` after its
 * first read: the moments between which another writer could get in.
 */
function handleWithHooks(
  handle: FileHandle,
  hooks: { beforeWrite?: () => Promise<void>; afterFirstRead?: () => Promise<void> },
): FileHandle {
  let hasRead = false;
  let hasWritten = false;
  return new Proxy(handle, {
    get(target, property, receiver) {
      if (property === 'read') {
        return async (...args: Parameters<FileHandle['read']>) => {
          const result = await target.read(...args);
          if (!hasRead) {
            hasRead = true;
            await hooks.afterFirstRead?.();
          }
          return result;
        };
      }
      if (property === 'write') {
        return async (...args: Parameters<FileHandle['write']>) => {
          if (!hasWritten) {
            hasWritten = true;
            await hooks.beforeWrite?.();
          }
          return target.write(...args);
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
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
const RATED_EXIF = exifSegment([0x01_0f, 0x47_46]);

test.each([
  ['no room left in its XMP', jpegOf(JFIF, xmpSegment(FULL_PACKET))],
  ['no XMP', jpegOf(JFIF)],
  ['a rating in its EXIF', jpegOf(RATED_EXIF, ROOMY_XMP)],
  ['EXIF that can’t be read', jpegOf(UNREADABLE_EXIF, ROOMY_XMP)],
  ['XMP split over several segments', jpegOf(ROOMY_XMP, extendedXmpSegment())],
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

test('a photo swapped for a new file between the check and the write is left whole', async () => {
  const file = await copyOfFixture('photo.jpg');
  const original = await bytesOf(file);
  const aside = path.join(path.dirname(file), 'aside.jpg');
  // Another writer's new file, as an app that saves a whole new copy would swap in.
  const swappedIn = Buffer.from(original);
  const handle = await open(file, 'r+');
  try {
    const swapBeforeWrite = handleWithHooks(handle, {
      beforeWrite: async () => {
        await rename(file, aside);
        await writeFile(file, swappedIn);
      },
    });
    const written = await writePhotoRatingInPlace(swapBeforeWrite, 5);
    expect(written.kind).toBe('in-place');
    // The edit landed in the old file, still open, so it is lost, and the new file is whole.
    expect((await bytesOf(file)).equals(swappedIn)).toBe(true);
    expectChangedOnlyIn(original, await bytesOf(aside), changedRangesOf(written));
    expect(readValue(await packetOf(aside), RATING)).toBe('5');
  } finally {
    await handle.close();
  }
});

test('a rating another writer changes after the read is not written over', async () => {
  const file = await copyOfFixture('photo.jpg');
  const handle = await open(file, 'r+');
  try {
    // The fixture is smaller than one window, so its first read takes in every segment, and
    // the next read is the check just before the write.
    const changeAfterRead = handleWithHooks(handle, {
      afterFirstRead: async () => {
        const bytes = await bytesOf(file);
        const rating = bytes.indexOf('<xmp:Rating>3<');
        bytes.write('4', rating + '<xmp:Rating>'.length);
        await writeFile(file, bytes);
      },
    });
    await expect(writePhotoRatingInPlace(changeAfterRead, 5)).rejects.toThrow(TagsError);
    expect(readValue(await packetOf(file), RATING)).toBe('4');
  } finally {
    await handle.close();
  }
});

test('two writers that rate a photo at once change the same byte, so it keeps one rating', async () => {
  const mac = await copyOfFixture('photo.jpg');
  const host = await copyOfFixture('photo.jpg');
  const macWrite = await writePhotoRating(mac, 4);
  const hostWrite = await writePhotoRating(host, 1);
  expect(macWrite).toEqual(hostWrite);
  // Whichever write lands last, the photo is the one that writer would have left on its own.
  const [{ position, length } = { length: 0, position: 0 }] = changedRangesOf(hostWrite);
  const hostBytes = await bytesOf(host);
  const bothWrites = await bytesOf(mac);
  hostBytes.copy(bothWrites, position, position, position + length);
  expect(bothWrites.equals(hostBytes)).toBe(true);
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
