import { type Replacement } from '#file-replacements';
import { type JpegLayout } from '#photos/jpeg/segments';
import { type JpegXmp } from '#photos/jpeg/xmp';
import type { NewPhotoMetadata, PhotoFormat } from '#photos/photo-format';
import type { WindowedFile } from '#windowed-file';
/** What a JPEG holds before its image: its segments, and the XMP among them. */
export interface JpegStart {
    layout: JpegLayout;
    xmp: JpegXmp | null;
}
/**
 * Reads what the JPEG `file` holds before its image. All of it is read at once, as one window of
 * the file, and what reads its parts after this takes them from there. So they are all from one
 * moment, even if another writer changes the file meanwhile, and one trip across a network share.
 */
export declare function readJpegStart(file: WindowedFile): Promise<JpegStart>;
/**
 * What to replace in the JPEG for its metadata to be `metadata`. If every replacement keeps its
 * length, nothing else has to change; `planNewPhoto` sees to what else moves if one doesn't.
 */
export declare function planMetadataEdits(file: WindowedFile, { layout, xmp }: JpegStart, { exifTagsToRemove, packet, replacesKeywords }: NewPhotoMetadata): Promise<Replacement[]>;
/** JPEG photos. */
export declare const jpegFormat: PhotoFormat;
