import { type Element } from '#matroska/ebml';
import type { WindowedFile } from '#windowed-file';
/** The IDs of the elements this package reads or writes. */
export declare const MATROSKA_IDS: {
    readonly cluster: 524531317;
    readonly ebml: 440786851;
    readonly seek: 19899;
    readonly seekHead: 290298740;
    readonly seekId: 21419;
    readonly seekPosition: 21420;
    readonly segment: 408125543;
    readonly simpleTag: 26568;
    readonly tag: 29555;
    readonly tagName: 17827;
    readonly tagString: 17543;
    readonly tags: 307544935;
    readonly targetTypeValue: 26826;
    readonly targets: 25536;
};
/** Where a Matroska file's tags are. */
export interface MatroskaLayout {
    segment: Element;
    /** The Segment's elements before its first Cluster. */
    firstElements: Element[];
    seekHead: Element | null;
    /** The Tags element, found among the first elements or through the SeekHead. */
    tags: Element | null;
}
/** A space in the file: from `start` up to `end`. */
export interface Space {
    start: number;
    end: number;
}
/** The data of `element`, refusing one larger than an element of tags would be. */
export declare function readData(file: WindowedFile, element: Element): Promise<Buffer>;
/** The data of each child of `data` with `id`. */
export declare function childrenWith(data: Buffer, id: number): Buffer[];
/** Refuses data with a CRC-32 among its children, which an edit would make wrong. */
export declare function refuseChecksums(data: Buffer): void;
/**
 * The space from `element`'s start to the end of the Voids right after it, which it can grow
 * into. An edit can leave several Voids in a row, such as a SeekHead's leftover room and the
 * Tags taken out after it, so they all count.
 */
export declare function spaceOf(file: WindowedFile, layout: MatroskaLayout, element: Element): Promise<Space>;
/** Where `file`'s tags are, reading only the first elements and what the SeekHead points at. */
export declare function readMatroskaLayout(file: WindowedFile): Promise<MatroskaLayout>;
