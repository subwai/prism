import type { WindowedFile } from '#windowed-file';
/** A segment of a JPEG file before its image data. */
export interface JpegSegment {
    /** The byte after 0xFF that says what the segment is, such as 0xE1 for APP1. */
    marker: number;
    /** Where its content starts, after its marker and length. */
    contentStart: number;
    /** How many bytes its content takes. */
    contentLength: number;
}
/** The marker of APP1, the segment that holds EXIF or XMP. */
export declare const APP1 = 225;
/**
 * The segments of the JPEG `file` before its image data, or `null` if it isn't a JPEG or its
 * segments don't fit in it. It reads only their markers and lengths, a few bytes each, which
 * the file's windows hold many of at once.
 */
export declare function readJpegSegments(file: WindowedFile): Promise<JpegSegment[] | null>;
