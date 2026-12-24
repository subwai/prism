import { keepsLength, type Replacement } from '#file-replacements';
import { afterImageEdits } from '#photos/jpeg/after-image';
import { exifEdits } from '#photos/jpeg/exif';
import { iptcKeywordEdits } from '#photos/jpeg/iptc';
import { multiPictureEdits } from '#photos/jpeg/multi-picture';
import { type JpegLayout, readJpegLayout, startsAsJpeg } from '#photos/jpeg/segments';
import { findXmp, type JpegXmp, xmpEdits } from '#photos/jpeg/xmp';
import type { NewPhotoMetadata, PhotoFormat } from '#photos/photo-format';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// A JPEG's metadata is in segments before its image, listed in `segments.ts`. Each kind of
// metadata has a module that says what to replace for the new one. If that changes the photo's
// length, what points at data after the image has to follow, which `multi-picture.ts` and
// `after-image.ts` see to.

/** What a JPEG holds before its image: its segments, and the XMP among them. */
export interface JpegStart {
  layout: JpegLayout;
  xmp: JpegXmp | null;
}

/** The most metadata read into memory at once, far more than any real photo has. */
const MAX_START_BYTES = 64 * 1024 * 1024;

/**
 * Reads what the JPEG `file` holds before its image. All of it is read at once, as one window of
 * the file, and what reads its parts after this takes them from there. So they are all from one
 * moment, even if another writer changes the file meanwhile, and one trip across a network share.
 */
export async function readJpegStart(file: WindowedFile): Promise<JpegStart> {
  const layout = await readJpegLayout(file);
  if (layout.scanStart > MAX_START_BYTES) {
    refuse('The JPEG’s metadata is too large.');
  }
  await file.read(0, layout.scanStart);
  return { layout, xmp: await findXmp(file, layout) };
}

/**
 * What to replace in the JPEG for its metadata to be `metadata`. If every replacement keeps its
 * length, nothing else has to change; `planNewPhoto` sees to what else moves if one doesn't.
 */
export async function planMetadataEdits(
  file: WindowedFile,
  { layout, xmp }: JpegStart,
  { exifTagsToRemove, packet, replacesKeywords }: NewPhotoMetadata,
): Promise<Replacement[]> {
  return [
    ...xmpEdits(layout, xmp, packet),
    ...(await exifEdits(file, layout, exifTagsToRemove)),
    ...(replacesKeywords ? await iptcKeywordEdits(file, layout) : []),
  ];
}

async function readXmp(file: WindowedFile): Promise<string | null> {
  return (await readJpegStart(file)).xmp?.packet ?? null;
}

async function planNewPhoto(
  file: WindowedFile,
  metadata: NewPhotoMetadata,
): Promise<Replacement[]> {
  const start = await readJpegStart(file);
  const edits = await planMetadataEdits(file, start, metadata);
  if (keepsLength(edits)) {
    return edits;
  }
  return [
    ...edits,
    ...(await multiPictureEdits(file, start.layout, edits)),
    ...(await afterImageEdits(file, start.layout, edits)),
  ];
}

/** JPEG photos. */
export const jpegFormat: PhotoFormat = { planNewPhoto, readXmp, startsAs: startsAsJpeg };
