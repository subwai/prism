import type { Replacement } from '#file-replacements';
import type { WindowedFile } from '#windowed-file';
/** A segment of a JPEG file before its image data. */
export interface JpegSegment {
    /** The byte after 0xFF that says what the segment is, such as 0xE1 for APP1. */
    marker: number;
    /** The first bytes of its content, one character each, which name what it holds. */
    name: string;
    /** Where it starts, at its marker. */
    position: number;
    /** Where its content starts, after its marker and length. */
    contentStart: number;
    /** Where it ends, and the next one starts. */
    end: number;
}
/** What a JPEG holds before its image data, and where that starts. */
export interface JpegLayout {
    /** Its segments, in order. */
    segments: JpegSegment[];
    /** Where the "start of scan" is: no metadata comes after it. */
    scanStart: number;
}
/** APP0, which holds JFIF, the header most JPEGs start with. */
export declare const APP0 = 224;
/** APP1, which holds EXIF or XMP. */
export declare const APP1 = 225;
/** APP2, which holds colour profiles and the list of a file's further images. */
export declare const APP2 = 226;
/** APP13, which holds Photoshop's data, IPTC among it. */
export declare const APP13 = 237;
/** Whether a file that starts with `start` is a JPEG: with the marker "start of image". */
export declare function startsAsJpeg(start: Buffer): boolean;
/**
 * The segments of the JPEG `file` before its image data. Refuses a file that isn't a JPEG, or
 * whose segments don't fit in it. It reads only the start of each segment, a few bytes, which
 * the file's windows hold many of at once.
 */
export declare function readJpegLayout(file: WindowedFile): Promise<JpegLayout>;
/** The content of `segment` after its first `skipped` bytes. */
export declare function readContent(file: WindowedFile, { contentStart, end }: JpegSegment, skipped: number): Promise<Buffer>;
/** A whole segment holding `content`, 65,533 bytes at most, as the length counts itself. */
export declare function segmentOf(marker: number, content: Buffer): Buffer;
/** What puts `bytes`, a whole segment or none, in the place of `segment`. */
export declare function replaceSegment({ end, position }: JpegSegment, bytes: Buffer): Replacement;
