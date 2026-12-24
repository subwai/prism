import { planPhotoRating, writePhotoRating, writePhotoRatingInPlace } from '#photos/photo-rating';
import { TagsError } from '#tags-error';
import { RATING, readValue } from '#xmp-packet';
import { bytesOf, copyOfFixture, MemoryFile } from '../../__tests__/files.ts';
import {
  changedRangesOf,
  expectChangedOnlyIn,
  JFIF,
  jpegOf,
  lightroomPacket,
  packetOf,
  segment,
  xmpSegment,
} from './jpeg-files.ts';
import { type FileHandle, open, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

// A JPEG's rating written in place while another program writes the same photo.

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

/** A file another writer rates 4 after its first `reads` reads. */
class FileRatedMeanwhile extends MemoryFile {
  #readsLeft: number;

  constructor(bytes: Buffer, reads: number) {
    super(bytes);
    this.#readsLeft = reads;
  }

  override async read(buffer: Buffer, offset: number, length: number, position: number) {
    const result = await super.read(buffer, offset, length, position);
    this.#readsLeft -= 1;
    if (this.#readsLeft === 0) {
      await this.write(Buffer.from('4'), 0, 1, this.bytes.indexOf('xmp:Rating="') + 12);
    }
    return result;
  }
}

test('a plan never takes another writer’s change for what it was worked out from', async () => {
  // A colour profile after the XMP, so what is before the image takes several reads.
  const profile = segment(0xe2, Buffer.alloc(60_000));
  const xmp = xmpSegment(lightroomPacket(' xmp:Rating="2" xmp:Label="Red"', 100));
  const photo = jpegOf(JFIF, xmp, profile, profile, profile);
  const wanted = Buffer.from(photo);
  wanted.write('5', photo.indexOf('xmp:Rating="') + 12);
  for (let reads = 1; reads <= 6; reads += 1) {
    const file = new FileRatedMeanwhile(photo, reads);
    const plan = await planPhotoRating({ file, name: 'a.jpg', rating: 5, size: photo.length });
    const changes = plan.kind === 'in-place' ? plan.changes : [];
    expect(changes).toHaveLength(1);
    for (const { after, before, position } of changes) {
      // The caller writes only over the bytes the plan expects.
      const isAsPlanned = file.bytes.subarray(position, position + before.length).equals(before);
      after.copy(file.bytes, position);
      expect(!isAsPlanned || file.bytes.equals(wanted)).toBe(true);
    }
  }
});
