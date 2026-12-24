import type { WindowedFile } from '#windowed-file';
/** A box of an ISO-BMFF file, by where its parts are in the file. */
export interface Box {
    /** Its four-letter type, such as `moov`. */
    type: string;
    /** Where its header starts. */
    start: number;
    /** Where its content starts, after its header and, for a `uuid` box, its 16-byte type. */
    contentStart: number;
    /** Where it ends: the start of the next box. */
    end: number;
    /** The 16-byte type of a `uuid` box, as 32 hexadecimal digits in capitals. */
    userType?: string;
    /** Whether its header says it runs to the end of the file, rather than giving its size. */
    runsToEnd: boolean;
}
/** Where a list of boxes starts and ends in a file. */
interface BoxList {
    start: number;
    end: number;
}
/**
 * The boxes of `file` from `start` to `end`, one at a time, reading only their headers. Whoever
 * looks for one box stops there, and the rest of the file is never read.
 */
export declare function walkBoxes(file: WindowedFile, { start, end }: BoxList): AsyncGenerator<Box>;
/**
 * The boxes of `file` from `start` to `end`, such as the whole file's top-level boxes or a box's
 * content, reading only their headers.
 */
export declare function readBoxes(file: WindowedFile, list: BoxList): Promise<Box[]>;
/**
 * The boxes of `bytes`, which are the content of a box already read, such as a `moov` box's.
 * Their positions are counted from `base`, where `bytes` start in the file.
 */
export declare function parseBoxes(bytes: Buffer, base?: number): Box[];
/**
 * The header of a box of `type` whose content, after its header, takes `contentLength` bytes. It
 * gives a 64-bit size only when a 32-bit one can't hold it.
 */
export declare function encodeBoxHeader(type: string, contentLength: number): Buffer;
/** A box of `type` holding `content`, after the 16-byte `userType` of a `uuid` box. */
export declare function encodeBox(type: string, content: Buffer, userType?: string): Buffer;
/**
 * A `free` box `length` bytes long, which every reader skips, to fill the space a smaller box
 * left. A box takes at least 8 bytes, so a gap of 1 to 7 can't be filled.
 */
export declare function encodeFreeBox(length: number): Buffer;
/**
 * Where to write `free` over the type of the box at `start`, which turns it into a box every
 * reader skips, of the same size, without moving anything: the bytes and the position.
 */
export declare function freeTypeAt(box: Box): {
    position: number;
    bytes: Buffer;
};
export {};
