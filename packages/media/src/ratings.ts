import { isRating, type Rating } from '@prism/shared';
import { ExifTool } from 'exiftool-vendored';
import path from 'node:path';

// A file's inode is its number on its disk, which a rename or move keeps.

// exifr reads XMP from these photos' files with the rest of their details; ExifTool reads it
// from the others, such as HEIC, AVIF and WebP, which exifr reads no XMP from, and from videos.
const READ_WITH_EXIFR = new Set(['.jpeg', '.jpg', '.png', '.tif', '.tiff']);
// At most two ExifTool processes read, started when first needed. Without a cap the background
// reads of photos' and videos' details would start one for every core. On the share, two read
// a video's rating in 90–155 ms each on average, which keeps up with the details reader, as
// about one entry in twenty is a video.
const MAX_READERS = 2;
// Ratings are written by processes of their own, so a long rewrite holds up neither the
// details reader nor another entry's rating; a fifth rating at once waits for one to finish.
const MAX_WRITERS = 4;
// ExifTool rewrites a whole video to change its rating, and copies it twice to keep it in
// place, so a large video on a network share can take minutes. ExifTool's usual limit, 30 s,
// would stop it partway, and stopping it while it copies the new file over the old one leaves
// the video half written. So a write may take hours, and closing waits for one under way.
const WRITE_TIME_LIMIT_MS = 6 * 60 * 60 * 1000;

/**
 * ExifTool, which runs Perl processes of its own until it is closed: some that read and some
 * that write. Each library worker needs only one of each, so this module keeps them.
 */
let reader: ExifTool | null = null;
let writer: ExifTool | null = null;

function exiftoolReader() {
  reader ??= new ExifTool({ maxProcs: MAX_READERS });
  return reader;
}

function exiftoolWriter() {
  writer ??= new ExifTool({
    endGracefulWaitTimeMillis: WRITE_TIME_LIMIT_MS,
    maxProcs: MAX_WRITERS,
    taskTimeoutMillis: WRITE_TIME_LIMIT_MS,
  });
  return writer;
}

/**
 * Stops ExifTool's processes, as the folder closes, once any rating being written is done; the
 * next call starts them again.
 */
export async function closeExifTool(): Promise<void> {
  const closing = [reader, writer];
  reader = null;
  writer = null;
  await Promise.all(closing.map((tool) => tool?.end()));
}

/** A rating as XMP holds it, or as Windows writes it in EXIF: anything else is no rating. */
export function ratingFrom(value: unknown): Rating | undefined {
  const stars = typeof value === 'string' ? Number(value) : value;
  return isRating(stars) ? stars : undefined;
}

/** Whether the photo `file`'s rating comes with the rest of its details, or needs ExifTool. */
export function readsRatingWithExifr(file: string): boolean {
  return READ_WITH_EXIFR.has(path.extname(file).toLowerCase());
}

/**
 * The rating the photo or video `file` keeps in XMP, read with ExifTool. `-fast` keeps it from
 * reading a video's frames: it reads the boxes around them and skips over the frames.
 */
export async function readRating(file: string): Promise<Rating | undefined> {
  const tags = await exiftoolReader().read(file, { readArgs: ['-fast', '-XMP-xmp:Rating'] });
  return ratingFrom(tags.Rating);
}

/**
 * Writes `rating` into the photo or video `file`'s XMP, as `xmp:Rating`, or with `null` removes it.
 * Ratings Windows wrote in EXIF go, so no other app finds an old one there. The file is
 * rewritten in place, keeping its inode, Finder tags and creation date.
 */
export async function writeRating(file: string, rating: Rating | null): Promise<void> {
  await exiftoolWriter().write(
    file,
    {},
    {
      // Minor problems, such as a maker note ExifTool would rather not touch, are no reason
      // to leave the rating unwritten.
      ignoreMinorErrors: true,
      writeArgs: [
        `-XMP-xmp:Rating=${rating ?? ''}`,
        '-EXIF:Rating=',
        '-EXIF:RatingPercent=',
        '-XMP-microsoft:RatingPercent=',
        '-overwrite_original_in_place',
      ],
    },
  );
}
