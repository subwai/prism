import { copyWithReplacements } from '#file-replacements';
import { gifFormat } from '#photos/gif';
import { heifFormat } from '#photos/heif/heif';
import { jpegFormat } from '#photos/jpeg/jpeg-format';
import type { OpenNewPhoto } from '#photos/new-photo-file';
import { type NewPhotoMetadata, PHOTO_START_BYTES, type PhotoFormat } from '#photos/photo-format';
import { pngFormat } from '#photos/png';
import { EXIF_KEYWORDS, EXIF_RATING, EXIF_RATING_PERCENT } from '#photos/tiff-ifd';
import { tiffFormat } from '#photos/tiff/tiff';
import { webpFormat } from '#photos/webp/webp';
import { checkWrittenTags, type FileTags, type TagChanges } from '#tags';
import { refuse } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { emptyPacket } from '#xmp-packet';
import { readXmpTags, withXmpTags } from '#xmp-tags';
import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';

// A photo's tags as this package reads and writes them by itself, whatever format the photo is in.
// `photo-tags.ts` adds ExifTool for the photos refused here.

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
export function refuseOtherExtensions(photo: string) {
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

/** The tags `photo` keeps in its XMP. */
export async function readFormatTags(photo: string): Promise<FileTags> {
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

/** Writes the photo `source` with `changes` made to its tags to `target`, and checks its tags. */
export async function writeFormatTags(
  { source, target }: OpenNewPhoto,
  changes: TagChanges,
): Promise<void> {
  const file = await windowedFileOf(source);
  const format = await formatOf(file);
  const metadata = metadataWith(await format.readXmp(file), changes);
  const replacements = await format.planNewPhoto(file, metadata);
  await copyWithReplacements({ replacements, size: file.size, source, target });
  const written = await format.readXmp(await windowedFileOf(target));
  checkWrittenTags(readXmpTags(written), changes);
}
