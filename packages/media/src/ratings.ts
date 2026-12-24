import { exifToolProgram } from '#exiftool';
import { mediaKind } from '#kinds';
import {
  type ByteRange,
  type PositionedFile,
  readPhotoTagsWithFallback,
  type SiteCounts,
  writeFileTags,
  writeFileTagsToOpenFile,
  writeNewPhotoWithFallback,
} from '@prism/file-tags';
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
}

/** The rating and site counts the photo `file` keeps in XMP, read in one go. */
export async function readXmpOfPhoto(file: string): Promise<XmpOfPhoto> {
  return readPhotoTagsWithFallback(file, { exifTool: await exifToolProgram() });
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
  await writeFileTags(file, { rating });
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
  return writeFileTagsToOpenFile({ changes: { rating }, file, name, size });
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
  await writeNewPhotoWithFallback({
    changes: { rating },
    exifTool: await exifToolProgram(),
    newFile,
    photo,
  });
}
