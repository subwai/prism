import { detailsExifTool, exifToolProgram } from '#exiftool';
import { mediaKind } from '#kinds';
import { readTags, type SiteCounts, TagsError, writeTags } from '@prism/file-tags';
import {
  type ByteRange,
  type PositionedFile,
  readXmpSiteCounts,
  writeNewPhoto,
  writeOpenVideoTags,
} from '@prism/file-tags/internals';
import { isRating, type Rating } from '@prism/shared';

// A file's inode is its number on its disk, which a rename or move keeps.

/** A rating as XMP holds it, or as Windows writes it in EXIF: anything else is no rating. */
export function ratingFrom(value: unknown): Rating | undefined {
  const stars = typeof value === 'string' ? Number(value) : value;
  return isRating(stars) ? stars : undefined;
}

/** What of a photo's XMP is read apart from the rest of its details. */
export interface XmpOfPhoto {
  rating?: Rating;
  /** What the site it was saved from counted of it. */
  siteCounts?: SiteCounts;
  /** Raw XMP packet text when the reader already loaded it. */
  xmp?: string;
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
 * Reads the photo's XMP with ExifTool. The packet is read whole because whatever saved a file from
 * a site keeps its counts there under a namespace of its own, which ExifTool names by whatever
 * prefix the file uses.
 */
async function readXmpWithExifTool(file: string): Promise<XmpOfPhoto> {
  // ExifTool's types name only the tags it knows of by name, which leave out the packet itself.
  const tags: { Rating?: unknown; XMP?: unknown } = await detailsExifTool().readRaw(file, {
    readArgs: ['-fast', '-b', '-XMP-xmp:Rating', '-XMP'],
  });
  const packet = packetText(tags.XMP);
  return {
    rating: ratingFrom(tags.Rating),
    siteCounts: packet === undefined ? undefined : readXmpSiteCounts(packet),
    ...(packet === undefined ? {} : { xmp: packet }),
  };
}

/**
 * The rating and site counts the photo `file` keeps in XMP, read in one go: by `@prism/file-tags`,
 * or by ExifTool for a photo that refuses. The background reads go through every photo of a
 * library, so this uses ExifTool processes that keep running, not `readTags`,
 * which starts ExifTool again for each photo and has it read the whole file.
 */
export async function readXmpOfPhoto(file: string): Promise<XmpOfPhoto> {
  try {
    return await readTags(file);
  } catch (error) {
    if (!(error instanceof TagsError)) {
      throw error;
    }
    return readXmpWithExifTool(file);
  }
}

/**
 * Writes `rating` into the video `file`, or with `null` removes it, with `@prism/file-tags`. Its
 * tags go in at their own length or at the end of the file, never moving its frames. A photo's
 * rating is written by the library's safe writer instead: see `writeNewPhotoWithRating`.
 */
export async function writeVideoRating(file: string, rating: Rating | null): Promise<void> {
  if (mediaKind(file) !== 'video') {
    throw new Error('Only a video’s rating is written here.');
  }
  await writeTags(file, { rating });
}

/**
 * Writes `rating` into an already-open video file through one handle (such as under the narrow
 * write lock), never moving its frames. Returns the byte ranges written.
 */
export function writeVideoRatingToOpenFile({
  file,
  name,
  rating,
  size,
}: {
  file: PositionedFile;
  name: string;
  rating: Rating | null;
  size: number;
}): Promise<ByteRange[]> {
  if (mediaKind(name) !== 'video') {
    throw new Error('Only a video’s rating is written here.');
  }
  return writeOpenVideoTags({ changes: { rating }, file, name, size });
}

/** A photo to write anew with another rating. */
export interface NewRatedPhoto {
  /** The photo as it is, which is only read. */
  photo: string;
  /** Where the new photo goes, which must not exist yet. */
  newFile: string;
  /** Its new rating, or `null` for none. */
  rating: Rating | null;
}

/**
 * Writes a new photo at `newFile` that is `photo` with `rating`, checked by reading it back, for
 * the caller to put in the photo's place: with `@prism/file-tags`, or with ExifTool for a photo it
 * can't write.
 */
export async function writeNewPhotoWithRating({
  newFile,
  photo,
  rating,
}: NewRatedPhoto): Promise<void> {
  await writeNewPhoto({
    changes: { rating },
    exifTool: await exifToolProgram(),
    newFile,
    photo,
  });
}
