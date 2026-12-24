import type { Replacement } from '#file-replacements';
import { FieldReader } from '#photos/heif/field-reader';
import { readRuns, replacementsOfContent, runsOfItem } from '#photos/heif/item-content';
import { refuseSharedBytes } from '#photos/heif/layout-checks';
import {
  findExifItems,
  findXmpItem,
  type PhotoItems,
  readPhotoItems,
} from '#photos/heif/photo-items';
import { xmpReplacements } from '#photos/heif/xmp-replacements';
import { type NewPhotoMetadata, type PhotoFormat, xmpTextOf } from '#photos/photo-format';
import { withoutFirstDirectoryTags } from '#photos/tiff-ifd';
import type { WindowedFile } from '#windowed-file';

// HEIC, HEIF and AVIF photos are all laid out as HEIF, a list of ISO-BMFF boxes: `ftyp`, then
// `meta`, which describes the items of the photo and says where in the file each one is, and `mdat`,
// which holds their content: the compressed image, the EXIF and the XMP.
//
// The rules for odd files here come from ExifTool's QuickTime.pm and WriteQuickTime.pl.

/**
 * The EXIF item's `content` without `tags` in its first directory, or `null` if it holds none. The
 * EXIF starts with 4 bytes that say how far after them its TIFF data starts.
 */
function withoutExifTags(content: Buffer, tags: ReadonlySet<number>): Buffer | null {
  const reader = new FieldReader(content);
  const headerLength = 4 + reader.number(4);
  const edited = withoutFirstDirectoryTags(content.subarray(headerLength), tags);
  return edited && Buffer.concat([content.subarray(0, headerLength), edited]);
}

/** What takes `tags` out of the photo's EXIF, at the same length, if it holds any of them. */
async function exifReplacements(
  file: WindowedFile,
  photo: PhotoItems,
  tags: ReadonlySet<number>,
): Promise<Replacement[]> {
  if (tags.size === 0) {
    return [];
  }
  const replacements: Replacement[] = [];
  for (const item of findExifItems(photo)) {
    const runs = runsOfItem(photo, item);
    const content = await readRuns(file, runs);
    // ExifTool leaves an item with no content where it takes all of the EXIF out.
    const edited = content.length === 0 ? null : withoutExifTags(content, tags);
    if (edited !== null) {
      refuseSharedBytes(photo, item, runs);
      replacements.push(...replacementsOfContent(runs, edited));
    }
  }
  return replacements;
}

async function readXmp(file: WindowedFile): Promise<string | null> {
  const photo = await readPhotoItems(file);
  const item = findXmpItem(photo);
  const content = item && (await readRuns(file, runsOfItem(photo, item)));
  // ExifTool leaves an item with no content where it takes all of the XMP out.
  return content === null || content.length === 0 ? null : xmpTextOf(content);
}

async function planNewPhoto(
  file: WindowedFile,
  { exifTagsToRemove, packet }: NewPhotoMetadata,
): Promise<Replacement[]> {
  const photo = await readPhotoItems(file);
  const exif = await exifReplacements(file, photo, exifTagsToRemove);
  // Without new XMP nothing moves: tags are taken out of the EXIF at its own length.
  return packet === null ? exif : [...exif, ...(await xmpReplacements(file, photo, packet))];
}

/** HEIC, HEIF and AVIF photos. */
export const heifFormat: PhotoFormat = {
  planNewPhoto,
  readXmp,
  // A video may start this way too, but has no `meta` box that lists a photo's items.
  startsAs: (start) => start.toString('latin1', 4, 8) === 'ftyp',
};
