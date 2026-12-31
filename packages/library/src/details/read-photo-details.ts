import { lookAtPhotoFile } from '#disk/media-file';
import type { ParsedAdjustmentsWrite, PhotoFile, ReadDetails, UnreadPhoto } from '@prism/catalog';
import { readExifWithXmp } from '@prism/media';
import { fileOfEntry } from '@prism/shared/entry-files';
import { parseXmpAdjustments } from '@prism/xmp-adjustments';

/** EXIF details read from a photo, plus active embedded Lightroom adjustments if present. */
export interface ReadPhotoDetailsResult {
  details: ReadDetails;
  /** Present only when embedded XMP holds active visual adjustments or unsupported flags. */
  embeddedAdjustments?: ParsedAdjustmentsWrite;
}

/**
 * Parses an already-read embedded XMP packet, returning a `storeAdjustments` write only when
 * active visual adjustments or unsupported flags exist. Unedited photos and exported files with
 * `crs:AlreadyApplied="True"` return `undefined` so `entry_adjustments` stays empty for them.
 */
export function parseEmbeddedAdjustments(
  id: string,
  xmp: string | undefined,
): ParsedAdjustmentsWrite | undefined {
  if (xmp === undefined) {
    return undefined;
  }
  try {
    const parsed = parseXmpAdjustments(xmp, { source: 'embedded' });
    const { adjustmentsHash } = parsed;
    // The rating and keywords are in the photo's details already, read from the same packet.
    const { metadata: _inDetails, ...adjustments } = parsed.adjustments;
    const hasUnsupported = (adjustments.unsupported?.length ?? 0) > 0;
    if (adjustmentsHash === null && !hasUnsupported) {
      return undefined;
    }
    return {
      adjustmentsHash,
      adjustmentsJson: JSON.stringify(adjustments),
      hasUnsupported,
      id,
      readState: 1,
      source: 'embedded',
    };
  } catch {
    return undefined;
  }
}

/**
 * The photo's file as its folder's read listed it, or `null` if that read could not look at it.
 * The catalog finds details it kept, or was handed over, of the same file by these values.
 */
export function fileAsListed(root: string, photo: UnreadPhoto): PhotoFile | null {
  const { id, size, modifiedMs } = photo;
  if (size === null || modifiedMs === null) {
    return null;
  }
  return { file: fileOfEntry(root, id), id, inode: photo.inode ?? '0', modifiedMs, size };
}

/**
 * Reads the details of `photo` from its file in `root`. They are stored against the file as its
 * folder's read listed it, so the file is not looked at first: a look is a trip across a network
 * share, and the share's speed limits how fast photos are read. Only a file that read could not
 * look at is looked at now.
 *
 * Also parses any embedded XMP packet already loaded by the EXIF read (zero extra disk reads).
 *
 * A file changed after its folder was read has the details of its new contents stored against its
 * old size and time. The next read of its folder lists the new size or time, which marks its
 * details unread, so it is read again: on launch for a folder whose times moved, at once for a
 * change the watcher sees, and at the weekly full read otherwise.
 */
export async function readDetailsFromDisk(
  root: string,
  photo: UnreadPhoto,
): Promise<ReadPhotoDetailsResult> {
  const file = fileAsListed(root, photo) ?? (await lookAtPhotoFile(root, photo.id));
  const { exif, xmp } = await readExifWithXmp(file.file);
  const embeddedAdjustments = parseEmbeddedAdjustments(photo.id, xmp);
  return {
    details: { ...file, exif },
    ...(embeddedAdjustments ? { embeddedAdjustments } : {}),
  };
}
