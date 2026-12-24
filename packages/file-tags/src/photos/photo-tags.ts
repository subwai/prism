import { copyWithReplacements } from '#file-replacements';
import { gifFormat } from '#photos/gif';
import { heifFormat } from '#photos/heif/heif';
import { jpegFormat } from '#photos/jpeg/jpeg-format';
import { type NewPhotoMetadata, PHOTO_START_BYTES, type PhotoFormat } from '#photos/photo-format';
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

/** The kinds of photo whose tags are read and written. */
const PHOTO_FORMATS: PhotoFormat[] = [
  gifFormat,
  heifFormat,
  jpegFormat,
  pngFormat,
  tiffFormat,
  webpFormat,
];
/** The extensions those photos have. */
const PHOTO_EXTENSIONS = new Set([
  '.avif',
  '.gif',
  '.heic',
  '.heif',
  '.jpeg',
  '.jpg',
  '.png',
  '.tif',
  '.tiff',
  '.webp',
]);

/** Whether this package reads and writes the tags of `photo`, by its extension. */
export function canTagPhoto(photo: string): boolean {
  return PHOTO_EXTENSIONS.has(path.extname(photo).toLowerCase());
}

/** Refuses a file whose name isn't a photo's, such as a camera's raw file, which may be a TIFF. */
function refuseOtherExtensions(photo: string) {
  if (!canTagPhoto(photo)) {
    refuse(`Tags can’t be kept in a ${path.extname(photo) || 'file without an extension'}.`);
  }
}

/**
 * What kind of photo `file` is, by how it starts rather than by its extension: sites often serve a
 * WebP or a PNG under a name that ends in `.jpg`, and it is saved with that name.
 */
async function formatOf(file: WindowedFile): Promise<PhotoFormat> {
  const start = await file.read(0, PHOTO_START_BYTES);
  return (
    PHOTO_FORMATS.find((format) => format.startsAs(start)) ??
    refuse('It isn’t a kind of photo that tags can be kept in.')
  );
}

async function windowedFileOf(handle: FileHandle): Promise<WindowedFile> {
  return new WindowedFile(handle, (await handle.stat()).size);
}

/**
 * The tags the photo keeps in its XMP. Keywords and ratings that other programs keep only in EXIF
 * or IPTC are not among them.
 */
export async function readPhotoTags(photo: string): Promise<FileTags> {
  refuseOtherExtensions(photo);
  const handle = await open(photo, 'r');
  try {
    const file = await windowedFileOf(handle);
    const format = await formatOf(file);
    return readXmpTags(await format.readXmp(file));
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
  /** The photo as it is, which is only read. Its extension must be a photo's, of any kind. */
  photo: string;
  /** Where the new photo goes, which must not exist yet. Its name can be anything. */
  newFile: string;
  /** The tags to change; what is left out stays as it is. */
  changes: TagChanges;
}

/** Writes the photo open as `source` to the new file open as `target`, and checks its tags. */
async function writeAndCheck(source: FileHandle, target: FileHandle, photo: NewPhoto) {
  const file = await windowedFileOf(source);
  const format = await formatOf(file);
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
  refuseOtherExtensions(newPhoto.photo);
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
