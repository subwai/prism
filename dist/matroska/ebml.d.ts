import type { WindowedFile } from '#windowed-file';
/** An element of an EBML file, by where its parts are in the file. */
export interface Element {
    /** Its ID, marker bit included, such as 0x1254C367 for Tags. */
    id: number;
    /** Where its ID starts. */
    start: number;
    /** Where its size starts, and how many bytes the size takes. */
    sizeStart: number;
    sizeLength: number;
    /** Where its data starts. */
    dataStart: number;
    /** Where it ends: where its parent ends if its size is unknown. */
    end: number;
    /** Whether its size is unknown, so it runs until its parent ends. */
    hasUnknownSize: boolean;
}
/** The ID of a Void element, whose data every reader skips. */
export declare const VOID_ID = 236;
/** The ID of a CRC-32 element, a checksum of the other elements beside it. */
export declare const CRC32_ID = 191;
/** The element whose header starts at `position` in `file`, inside a parent that ends at `end`. */
export declare function readElement(file: WindowedFile, position: number, end: number): Promise<Element>;
/**
 * The elements of `bytes`, which are the data of an element already read, such as a Tags
 * element's. Their positions are counted from `base`, where `bytes` start in the file.
 */
export declare function parseElements(bytes: Buffer, base?: number): Element[];
/** The bytes of `id`, marker bit included. */
export declare function encodeId(id: number): Buffer;
/** `size` as a varint of exactly `length` bytes, or `null` if it doesn't fit in that many. */
export declare function encodeSize(size: number, length: number): Buffer | null;
/** An element of `id` holding `data`, its size in `sizeLength` bytes, or the fewest it takes. */
export declare function encodeElement(id: number, data: Buffer, sizeLength?: number): Buffer<ArrayBuffer>;
/** `value` as an unsigned integer's data: big-endian, in the fewest bytes, at least one. */
export declare function encodeUnsigned(value: number): Buffer;
/** The unsigned integer `data` holds, big-endian. */
export declare function readUnsigned(data: Buffer): number;
/**
 * The header of a Void element `length` bytes long, header included, whose data is whatever is
 * already there: written over the start of an element, it makes readers skip all of it. Needs
 * at least 2 bytes, the fewest an element takes.
 */
export declare function voidHeader(length: number): Buffer;
/** A Void element `length` bytes long, its data zeros, or nothing for a length of 0. */
export declare function encodeVoid(length: number): Buffer;
/**
 * The bytes to write over a space `length` bytes long to put an element of `id` holding `data`
 * there: the element, then the header of a Void that fills the rest, whose data is whatever is
 * there already, so nothing past its header is written. `null` if it can't fill the space exactly:
 * a gap of one byte can't be a Void, so the element's size takes a byte more then.
 */
export declare function fillSpace(id: number, data: Buffer, length: number): Buffer | null;
