import type { Replacement } from '#file-replacements';
import { type JpegLayout, type JpegSegment } from '#photos/jpeg/segments';
import type { WindowedFile } from '#windowed-file';
/** Where a JPEG keeps its XMP packet, and the packet's text. */
export interface JpegXmp {
    segment: JpegSegment;
    /** Its text, without the zero bytes some apps pad it with. */
    packet: string;
}
/**
 * The JPEG's one XMP packet, or `null` if it has none. Refuses two packets, XMP under a name other
 * programs may still read, and tags in extended XMP, which would contradict new ones in the packet.
 */
export declare function findXmp(file: WindowedFile, { segments }: JpegLayout): Promise<JpegXmp | null>;
/**
 * What makes `packet` the JPEG's XMP in the place of `old`: written over it at the same length if
 * it leaves room for that, so nothing else in the photo moves, or else in a new segment.
 */
export declare function xmpEdits(layout: JpegLayout, old: JpegXmp | null, packet: string | null): Replacement[];
