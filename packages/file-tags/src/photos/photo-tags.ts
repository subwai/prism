import { copyWithReplacements } from '#file-replacements';
import { gifFormat } from '#photos/gif';
import { heifFormat } from '#photos/heif/heif';
import { jpegFormat } from '#photos/jpeg/jpeg-format';
import type { NewPhotoMetadata, PhotoFormat } from '#photos/photo-format';
import { pngFormat } from '#photos/png';
import { EXIF_KEYWORDS, EXIF_RATING, EXIF_RATING_PERCENT } from '#photos/tiff-ifd';
import { tiffFormat } from '#photos/tiff/tiff';
import { webpFormat } from '#photos/webp/webp';
import { checkWrittenTags, type FileTags, refuseInvalidChanges, type TagChanges } from '#tags';
import { refuse } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { emptyPacket } from '#xmp-packet';
import { readXmpTags, withXmpTags } from '#xmp-tags';
import { type FileHandle, open, rm } from 'node:fs/promises';
import path from 'node:path';

// A photo's tags are in its XMP. Most kinds of photo have no room in them for a longer packet, so
// a change makes a new photo beside the old one, which the caller puts in its place: only the
// caller knows what else goes with a file, such as Finder's tags, and who else is writing it.

/** The kinds of photo whose tags are read and written, by extension. */
const PHOTO_FORMATS = new Map<string, PhotoFormat>([
  ['.avif', heifFormat],
  ['.gif', gifFormat],
  ['.heic', heifFormat],
  ['.heif', heifFormat],
  ['.jpeg', jpegFormat],
  ['.jpg', jpegFormat],
  ['.png', pngFormat],
  ['.tif', tiffFormat],
  ['.tiff', tiffFormat],
  ['.webp', webpFormat],
]);

/** Whether this package reads and writes the tags of `photo`, by its extension. */
export function canTagPhoto(photo: string): boolean {
  return PHOTO_FORMATS.has(path.extname(photo).toLowerCase());
}

function formatOf(photo: string): PhotoFormat {
  const format = PHOTO_FORMATS.get(path.extname(photo).toLowerCase());
  if (!format) {
    refuse(`Tags can’t be kept in a ${path.extname(photo) || 'file without an extension'}.`);
  }
  return format;
}

async function windowedFileOf(handle: FileHandle): Promise<WindowedFile> {
  return new WindowedFile(handle, (await handle.stat()).size);
}

/**
 * The tags the photo keeps in its XMP. Keywords and ratings that other programs keep only in EXIF
 * or IPTC are not among them.
 */
export async function readPhotoTags(photo: string): Promise<FileTags> {
  const format = formatOf(photo);
  const handle = await open(photo, 'r');
  try {
    return readXmpTags(await format.readXmp(await windowedFileOf(handle)));
  } finally {
    await handle.close();
  }
}

/** The tags of a photo's EXIF that would contradict `changes`. */
function exifTagsReplacedBy({ keywords, rating }: TagChanges): Set<number> {
  return new Set([
    ...(rating === undefined ? [] : [EXIF_RATING, EXIF_RATING_PERCENT]),
    ...(keywords === undefined ? [] : [EXIF_KEYWORDS]),
  ]);
}

/** What the metadata of a photo whose XMP is `packet` becomes with `changes`. */
export function metadataWith(packet: string | null, changes: TagChanges): NewPhotoMetadata {
  const start = packet ?? emptyPacket();
  const edited = withXmpTags(start, changes);
  return {
    exifTagsToRemove: exifTagsReplacedBy(changes),
    // Taking a tag out of a photo with no XMP needs none.
    packet: packet === null && edited === start ? null : edited,
    replacesKeywords: changes.keywords !== undefined,
  };
}

/** A photo to write anew with other tags. */
export interface NewPhoto {
  /** The photo as it is, which is only read. Its extension says what kind it is. */
  photo: string;
  /** Where the new photo goes, which must not exist yet. Its name can be anything. */
  newFile: string;
  /** The tags to change; what is left out stays as it is. */
  changes: TagChanges;
}

/** Writes the photo open as `source` to the new file open as `target`, and checks its tags. */
async function writeAndCheck(source: FileHandle, target: FileHandle, photo: NewPhoto) {
  const format = formatOf(photo.photo);
  const file = await windowedFileOf(source);
  const metadata = metadataWith(await format.readXmp(file), photo.changes);
  const replacements = await format.planNewPhoto(file, metadata);
  await copyWithReplacements({ replacements, size: file.size, source, target });
  // A copy has its original's permissions, whatever the program's own defaults are.
  await target.chmod((await source.stat()).mode);
  const written = await format.readXmp(await windowedFileOf(target));
  checkWrittenTags(readXmpTags(written), photo.changes);
}

/**
 * Writes a new photo at `newFile` that is `photo` with `changes` made to its tags, and reads its
 * tags back. Everything but its metadata is copied byte for byte. Rejects with a `TagsError` for a
 * photo it can't change safely, leaving nothing at `newFile`. It doesn't flush the new file.
 */
export async function writeNewPhotoWithTags(newPhoto: NewPhoto): Promise<void> {
  formatOf(newPhoto.photo);
  refuseInvalidChanges(newPhoto.changes);
  const source = await open(newPhoto.photo, 'r');
  try {
    // `wx+` fails if the file exists, so nothing is ever written over.
    const target = await open(newPhoto.newFile, 'wx+');
    try {
      await writeAndCheck(source, target, newPhoto);
    } catch (error) {
      await rm(newPhoto.newFile, { force: true });
      throw error;
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}
