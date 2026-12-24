import type { Replacement } from '#file-replacements';
import { type JpegLayout, type JpegSegment } from '#photos/jpeg/segments';
import type { WindowedFile } from '#windowed-file';
/** Whether `segment` holds EXIF. */
export declare function isExif({ marker, name }: JpegSegment): boolean;
/** What takes `tags` out of the JPEG's EXIF, keeping its length. */
export declare function exifEdits(file: WindowedFile, layout: JpegLayout, tags: ReadonlySet<number>): Promise<Replacement[]>;
/** The camera's own notes in the JPEG's EXIF, one for each EXIF segment that has them. */
export declare function readMakerNotes(file: WindowedFile, layout: JpegLayout): Promise<Buffer[]>;
