/**
 * What a `WindowedFile` reads and writes through: Node's `FileHandle`, or anything that reads,
 * writes and syncs by position the same way, such as a file opened under a lock by native code.
 */
export interface PositionedFile {
    read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<{
        bytesRead: number;
    }>;
    write: (buffer: Buffer, offset: number, length: number, position: number) => Promise<unknown>;
    sync: () => Promise<void>;
}
/**
 * A file read in windows of 64 KB, keeping the last one, so reading header after header of the
 * small parts of a file is one read of the disk rather than one each. Reads past the end of the
 * file come back short.
 */
/** A run of bytes in a file: where it starts, and how many bytes it takes. */
export interface WrittenByteRange {
    position: number;
    length: number;
}
export declare class WindowedFile {
    #private;
    constructor(handle: PositionedFile, size: number);
    /** The file's length in bytes, which a write at its end adds to. */
    get size(): number;
    /** Every byte range written through this file, in the order it was written. */
    get writtenRanges(): readonly WrittenByteRange[];
    /** Up to `length` bytes from `position`, fewer where the file ends. */
    read(position: number, length: number): Promise<Buffer>;
    /**
     * Up to `length` bytes from `position` as the disk holds them now, read past the window, to see
     * whether another writer changed them since they were first read.
     */
    readFromDisk(position: number, length: number): Promise<Buffer>;
    /**
     * Writes `bytes` at `position` and waits until the disk has them, so a later write never lands
     * before an earlier one. Writing at the end makes the file longer.
     */
    write(position: number, bytes: Buffer): Promise<void>;
}
