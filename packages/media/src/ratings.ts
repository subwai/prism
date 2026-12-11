import { ratingsExifTool } from '#exiftool';
import { mediaKind } from '#kinds';
import { writeFileTags, writePhotoRating } from '@prism/file-tags';
import { isRating, type Rating } from '@prism/shared';
import type { WriteTags } from 'exiftool-vendored';
import { open } from 'node:fs/promises';
import path from 'node:path';

// A file's inode is its number on its disk, which a rename or move keeps.

// exifr reads XMP from these photos' files with the rest of their details; ExifTool reads it
// from the others, such as HEIC, AVIF and WebP, which exifr reads no XMP from.
const READ_WITH_EXIFR = new Set(['.jpeg', '.jpg', '.png', '.tif', '.tiff']);

/** A rating as XMP holds it, or as Windows writes it in EXIF: anything else is no rating. */
export function ratingFrom(value: unknown): Rating | undefined {
  const stars = typeof value === 'string' ? Number(value) : value;
  return isRating(stars) ? stars : undefined;
}

/** Whether the photo `file`'s XMP comes with the rest of its details, or needs ExifTool. */
export function readsXmpWithExifr(file: string): boolean {
  return READ_WITH_EXIFR.has(path.extname(file).toLowerCase());
}

/** What a photo keeps in XMP that ExifTool reads for it. */
export interface XmpOfPhoto {
  rating?: Rating;
  /** The whole XMP packet, as the file holds it. */
  packet?: string;
}

/** The XMP packet as ExifTool gives binary data with `-b`: as text, or as `base64:` and Base64. */
function packetText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const base64 = 'base64:';
  return value.startsWith(base64)
    ? Buffer.from(value.slice(base64.length), 'base64').toString('utf8')
    : value;
}

/**
 * The rating the photo `file` keeps in XMP, and its whole XMP packet, read with ExifTool in one
 * call. The packet is read whole because whatever saved a file from a site keeps its counts
 * there under a namespace of its own, which ExifTool names by whatever prefix the file uses.
 */
export async function readXmpOfPhoto(file: string): Promise<XmpOfPhoto> {
  // ExifTool's types name only the tags it knows of by name, which leave out the packet itself.
  const tags: { Rating?: unknown; XMP?: unknown } = await ratingsExifTool().readRaw(file, {
    readArgs: ['-fast', '-b', '-XMP-xmp:Rating', '-XMP'],
  });
  const rating = ratingFrom(tags.Rating);
  const packet = packetText(tags.XMP);
  return {
    ...(rating === undefined ? {} : { rating }),
    ...(packet === undefined ? {} : { packet }),
  };
}

/** How `writeRating` wrote a rating into a file. */
export type RatingWrite =
  | {
      /** It is in the file, written where the file is, or was there already. */
      kind: 'written';
    }
  | {
      /**
       * Only a new copy of the photo can hold it, made with `rewritePhotoWithRating` and swapped
       * in for the photo. Nothing in the photo was changed.
       */
      kind: 'needs-new-file';
      /** Why it couldn't be written in place, in words. */
      reason: string;
    };

/**
 * Writes `rating` into the photo or video `file`, or with `null` removes it, changing only a few
 * bytes where the file is, with `@prism/file-tags`. A video's tags go in at their own length or
 * at the end of the file, never moving its frames. A JPEG's rating goes in the room its XMP
 * leaves for edits, through one open handle, so a photo swapped for a new file meanwhile is left
 * whole. Any other photo, or a JPEG with no room, is left as it is, and the result says it needs
 * a new file.
 */
export async function writeRating(file: string, rating: Rating | null): Promise<RatingWrite> {
  if (mediaKind(file) === 'video') {
    await writeFileTags(file, { rating });
    return { kind: 'written' };
  }
  const written = await writePhotoRating(file, rating);
  return written.kind === 'in-place'
    ? { kind: 'written' }
    : { kind: 'needs-new-file', reason: written.reason };
}

/**
 * The tags ExifTool writes for `rating`: `xmp:Rating`, and no ratings anywhere else, so no other
 * app finds an old one in Windows' EXIF tags or its percentage in XMP. ExifTool's types name
 * tags without their group, so these are given as the strings ExifTool reads.
 */
function ratingTags(rating: Rating | null): WriteTags {
  return {
    'EXIF:Rating': null,
    'EXIF:RatingPercent': null,
    'XMP-microsoft:RatingPercent': null,
    'XMP-xmp:Rating': rating,
  } as WriteTags;
}

/**
 * Writes `rating` into the photo `file` with ExifTool, as `xmp:Rating`, or with `null` removes it,
 * by writing the photo anew and putting the new file in its place. It is only for a copy of a
 * photo, made to be swapped in for the photo once this resolves: the copy is flushed to disk and
 * its rating read back, so it is whole before it takes the photo's place. ExifTool gives new XMP
 * room for later edits, so the next rating of a JPEG is written in place.
 */
export async function rewritePhotoWithRating(file: string, rating: Rating | null): Promise<void> {
  await ratingsExifTool().write(file, ratingTags(rating), {
    // Minor problems, such as a maker note ExifTool would rather not touch, are no reason
    // to leave the rating unwritten.
    ignoreMinorErrors: true,
    writeArgs: ['-overwrite_original'],
  });
  await flushToDisk(file);
  const written = await readXmpOfPhoto(file);
  if ((written.rating ?? null) !== rating) {
    throw new Error('The photo’s rating didn’t read back as it was written.');
  }
}

/** Waits until the disk holds everything written to `file`. */
async function flushToDisk(file: string) {
  // Windows flushes only a file open for writing.
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
