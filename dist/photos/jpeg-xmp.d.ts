import type { WindowedFile } from '#windowed-file';
/** Where a JPEG keeps its XMP packet, and the packet as it was read. */
export interface PacketInFile {
    /** Where the packet's text starts. */
    position: number;
    /** Its text, as UTF-8, without the zero bytes some apps pad it with. */
    bytes: Buffer;
    text: string;
}
/** Where the photo's XMP packet is, or why its rating can't be written in place. */
export type PacketSearch = {
    kind: 'found';
    packet: PacketInFile;
} | {
    kind: 'no-packet';
} | {
    kind: 'not-in-place';
    reason: string;
};
/**
 * Finds the XMP packet that keeps the rating of the JPEG `file`, or says why its rating can't be
 * written there: a file that isn't a JPEG, a packet split over several segments, or EXIF that
 * holds a rating too. It reads only the photo's segment headers, its EXIF and its XMP.
 */
export declare function findJpegRatingPacket(file: WindowedFile): Promise<PacketSearch>;
