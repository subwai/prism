import { ratingsExifTool } from '#exiftool';
import { mediaKind } from '#kinds';
import { writeFileTags } from '@prism/file-tags';
import { isRating, type Rating } from '@prism/shared';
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

/**
 * Writes `rating` into the photo or video `file`, or with `null` removes it. A video's goes in
 * with `@prism/file-tags`, which changes only a few KB of it and never moves its frames; see
 * `writePhotoRating` for a photo's.
 */
export function writeRating(file: string, rating: Rating | null): Promise<void> {
  return mediaKind(file) === 'video'
    ? writeFileTags(file, { rating })
    : writePhotoRating(file, rating);
}

/**
 * Writes `rating` into the photo `file`'s XMP, as `xmp:Rating`, or with `null` removes it.
 * Ratings Windows wrote in EXIF go, so no other app finds an old one there. The file is
 * rewritten in place, keeping its inode, Finder tags and creation date.
 */
async function writePhotoRating(file: string, rating: Rating | null): Promise<void> {
  await ratingsExifTool().write(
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
