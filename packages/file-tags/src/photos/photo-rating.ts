import { findJpegRatingPacket, type PacketInFile } from '#photos/jpeg-xmp';
import type { Stars } from '#stars';
import { refuse, TagsError } from '#tags-error';
import { type PositionedFile, WindowedFile } from '#windowed-file';
import { encodePacket, RATING, RATING_PERCENT, withValue } from '#xmp-packet';
import type { Stats } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';

// A photo's rating is written into the XMP packet a JPEG keeps in an APP1 segment, in the
// whitespace the packet leaves for edits, so the file keeps its length and only the bytes that
// differ are written. Everything goes through one open handle: if another writer swaps a new
// file in under the same name meanwhile, the write lands in the old file, which is a lost edit
// rather than a damaged photo. Two writers that rate the same photo at once write the same few
// bytes at the same place, so the photo is left with one of the two ratings, never a mix.
//
// Whatever can't be edited that way is left as it is and reported, so the caller can write a new
// file instead: a photo that isn't a JPEG, no XMP, no room in it, or a rating EXIF holds too.
//
// `planPhotoRating` only works out which bytes would change, for a caller that checks and writes
// them itself, such as one that keeps the old bytes in a journal first.

/** A run of bytes in a file: where it starts, and how many bytes it takes. */
export interface ByteRange {
  position: number;
  length: number;
}

/** One run of bytes a rating changes: where it starts, the bytes there now, and the new ones. */
export interface ByteChange {
  position: number;
  /** The bytes the file holds there now, as long as `after`. */
  before: Buffer;
  after: Buffer;
}

/** What a photo's rating would change in place, worked out without writing anything. */
export type PhotoRatingPlan =
  | {
      /** The rating fits where the photo keeps it. */
      kind: 'in-place';
      /** The bytes to change, none if the photo already holds the rating. */
      changes: ByteChange[];
    }
  | {
      /** The rating can't be written in place. */
      kind: 'not-in-place';
      /** Why, in words. */
      reason: string;
    };

/** What writing a photo's rating in place did. */
export type PhotoRatingWrite =
  | {
      /** The rating was written into the photo where it is, or was already there. */
      kind: 'in-place';
      /** The bytes it changed, none if the photo already held the rating. */
      changedRanges: ByteRange[];
    }
  | {
      /** The rating can't be written in place; nothing in the photo was changed. */
      kind: 'not-in-place';
      /** Why, in words. */
      reason: string;
    };

/** The photos whose rating can be written in place, by extension. */
const IN_PLACE_PHOTOS = new Set(['.jpeg', '.jpg']);

const ONLY_JPEGS = 'Only a JPEG’s rating is written in place.';

/** One second, by which a write moves the modified time forward if the system didn't. */
const ONE_SECOND_MS = 1000;

function notInPlace(reason: string): PhotoRatingWrite {
  return { kind: 'not-in-place', reason };
}

/**
 * `packet` with `rating` as `xmp:Rating`, or with `null` without one. `MicrosoftPhoto:Rating`,
 * the percentage that marks a site's rating, goes, as a person's rating isn't a site's.
 */
function withRating(packet: string, rating: Stars | null): string {
  return withValue(withValue(packet, RATING, rating), RATING_PERCENT, null);
}

/** The packet with the new rating, or why it can't be made. */
type PacketEdit = { kind: 'edited'; bytes: Buffer } | { kind: 'not-in-place'; reason: string };

/** `packet` with `rating`, as many bytes as it was, or why it can't be made. */
function editPacket(packet: PacketInFile, rating: Stars | null): PacketEdit {
  let edited: string;
  try {
    edited = withRating(packet.text, rating);
  } catch (error) {
    if (error instanceof TagsError) {
      return { kind: 'not-in-place', reason: error.message };
    }
    throw error;
  }
  const bytes = encodePacket(edited, packet.bytes.length);
  return bytes === null
    ? { kind: 'not-in-place', reason: 'Its XMP has no room left for the rating.' }
    : { bytes, kind: 'edited' };
}

/** The one run of bytes from the first that differs to the last, or `null` if none differ. */
function differingRange(before: Buffer, after: Buffer): { start: number; end: number } | null {
  let start = 0;
  while (start < before.length && before[start] === after[start]) {
    start += 1;
  }
  if (start === before.length) {
    return null;
  }
  let end = before.length;
  while (before[end - 1] === after[end - 1]) {
    end -= 1;
  }
  return { end, start };
}

/**
 * Moves the photo's modified time forward if the write didn't, as on a disk that keeps it to the
 * second, or for a photo whose time was ahead of the clock. Whatever looks for changed files by
 * their size and modified time would otherwise miss the new rating.
 */
async function moveModifiedTimeForward(handle: FileHandle, before: Stats) {
  const after = await handle.stat();
  if (after.mtimeMs <= before.mtimeMs) {
    await handle.utimes(after.atime, new Date(before.mtimeMs + ONE_SECOND_MS));
  }
}

/**
 * Writes the bytes of `edited` that differ from `packet` into the photo, once a fresh read shows
 * the packet as it was read: if another writer changed it since, nothing is written.
 */
async function writeChangedBytes(
  file: WindowedFile,
  packet: PacketInFile,
  edited: Buffer,
): Promise<ByteRange[]> {
  const changed = differingRange(packet.bytes, edited);
  if (changed === null) {
    return [];
  }
  const now = await file.readFromDisk(packet.position, packet.bytes.length);
  if (!now.equals(packet.bytes)) {
    refuse('The photo’s XMP changed while its rating was being written.');
  }
  const position = packet.position + changed.start;
  await file.write(position, edited.subarray(changed.start, changed.end));
  const written = await file.readFromDisk(packet.position, edited.length);
  if (!written.equals(edited)) {
    throw new Error('The photo’s rating didn’t read back as it was written.');
  }
  return [{ length: changed.end - changed.start, position }];
}

/** The packet as the photo holds it and as the rating would leave it, or why it can't be edited. */
type PacketPlan =
  | { kind: 'unchanged' }
  | { kind: 'edit'; packet: PacketInFile; edited: Buffer }
  | { kind: 'not-in-place'; reason: string };

/** How the JPEG `file`'s XMP packet would change to hold `rating`, without writing anything. */
async function planPacketEdit(file: WindowedFile, rating: Stars | null): Promise<PacketPlan> {
  const search = await findJpegRatingPacket(file);
  switch (search.kind) {
    case 'not-in-place': {
      return { kind: 'not-in-place', reason: search.reason };
    }
    case 'no-packet': {
      // With no XMP there is no rating to take out, as long as EXIF holds none either.
      return rating === null
        ? { kind: 'unchanged' }
        : { kind: 'not-in-place', reason: 'It has no XMP to keep a rating in.' };
    }
    default: {
      const edit = editPacket(search.packet, rating);
      if (edit.kind === 'not-in-place') {
        return edit;
      }
      return differingRange(search.packet.bytes, edit.bytes) === null
        ? { kind: 'unchanged' }
        : { edited: edit.bytes, kind: 'edit', packet: search.packet };
    }
  }
}

/** The one run of bytes that differs between `packet` and `edited`. */
function changeBetween(packet: PacketInFile, edited: Buffer): ByteChange[] {
  const changed = differingRange(packet.bytes, edited);
  return changed === null
    ? []
    : [
        {
          after: edited.subarray(changed.start, changed.end),
          before: packet.bytes.subarray(changed.start, changed.end),
          position: packet.position + changed.start,
        },
      ];
}

/** What `planPhotoRating` works out for. */
export interface PhotoToRate {
  /** The photo's name or path, whose extension says whether it is a JPEG. */
  name: string;
  /** The photo, open to read. */
  file: PositionedFile;
  /** Its size in bytes. */
  size: number;
  /** The rating to give it, or `null` to take its rating out. */
  rating: Stars | null;
}

/**
 * Works out which bytes of the photo writing `rating` in place would change, reading it through
 * `file` and writing nothing, or why it can't be written in place. The caller checks the bytes
 * are still there and writes them, and moves the modified time forward.
 */
export async function planPhotoRating({
  name,
  file,
  size,
  rating,
}: PhotoToRate): Promise<PhotoRatingPlan> {
  if (!IN_PLACE_PHOTOS.has(path.extname(name).toLowerCase())) {
    return { kind: 'not-in-place', reason: ONLY_JPEGS };
  }
  const plan = await planPacketEdit(new WindowedFile(file, size), rating);
  switch (plan.kind) {
    case 'unchanged': {
      return { changes: [], kind: 'in-place' };
    }
    case 'edit': {
      return { changes: changeBetween(plan.packet, plan.edited), kind: 'in-place' };
    }
    default: {
      return plan;
    }
  }
}

/**
 * Writes `rating` into the JPEG open as `handle`, or with `null` takes it out, changing only
 * bytes of its XMP packet and keeping its length. Everything is read and written through
 * `handle`. Resolves with the bytes it changed, or with why it can't write in place, having
 * changed nothing. Rejects with a `TagsError`, having changed nothing, if another writer changed
 * the packet while this one was reading it.
 */
export async function writePhotoRatingInPlace(
  handle: FileHandle,
  rating: Stars | null,
): Promise<PhotoRatingWrite> {
  const before = await handle.stat();
  const file = new WindowedFile(handle, before.size);
  const plan = await planPacketEdit(file, rating);
  switch (plan.kind) {
    case 'unchanged': {
      return { changedRanges: [], kind: 'in-place' };
    }
    case 'not-in-place': {
      return notInPlace(plan.reason);
    }
    default: {
      const changedRanges = await writeChangedBytes(file, plan.packet, plan.edited);
      await moveModifiedTimeForward(handle, before);
      return { changedRanges, kind: 'in-place' };
    }
  }
}

/**
 * Writes `rating` into the XMP of the photo `file`, or with `null` takes it out, in place: only
 * the bytes that differ are written, in the room the XMP packet leaves for edits, so the photo
 * keeps its length, and its modified time moves forward. Resolves with the bytes it changed, or
 * with why the rating can't be written in place, such as a photo that isn't a JPEG or whose XMP
 * has no room left, having changed nothing. Rejects with a `TagsError`, having changed nothing,
 * if another writer changed the XMP meanwhile, and with the system's error for a photo that
 * can't be opened to write.
 */
export async function writePhotoRating(
  file: string,
  rating: Stars | null,
): Promise<PhotoRatingWrite> {
  if (!IN_PLACE_PHOTOS.has(path.extname(file).toLowerCase())) {
    return notInPlace(ONLY_JPEGS);
  }
  const handle = await open(file, 'r+');
  try {
    return await writePhotoRatingInPlace(handle, rating);
  } finally {
    await handle.close();
  }
}
