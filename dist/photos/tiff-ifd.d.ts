/** The size of the header: the byte order, the number 42, and where the first directory is. */
export declare const TIFF_HEADER_BYTES = 8;
/** The tags Windows keeps a rating in: the stars, and the percentage. */
export declare const EXIF_RATING = 18246;
export declare const EXIF_RATING_PERCENT = 18249;
/** The tag Windows keeps keywords in. */
export declare const EXIF_KEYWORDS = 40094;
/** Reads and writes numbers in the byte order a file is in: shorts of 2 bytes, longs of 4. */
export interface ByteOrder {
    readShort: (bytes: Buffer, at: number) => number;
    readLong: (bytes: Buffer, at: number) => number;
    writeShort: (bytes: Buffer, value: number, at: number) => void;
    writeLong: (bytes: Buffer, value: number, at: number) => void;
}
/** What the header of TIFF data says. */
export interface TiffHeader {
    order: ByteOrder;
    /** Where the first directory starts. */
    firstDirectory: number;
}
/** The header `bytes` starts with, or `null` if it isn't TIFF's. */
export declare function readTiffHeader(bytes: Buffer): TiffHeader | null;
/** How many bytes a directory of `entryCount` entries takes, from its count to its end. */
export declare function directoryLength(entryCount: number): number;
/** A tag's entry in a directory. */
export interface DirectoryEntry {
    /** The tag's number. */
    tag: number;
    /** The number of the type of its values, such as 1 for bytes. */
    type: number;
    /** How many values it has. */
    count: number;
    /** The whole entry as it is kept, whose last four bytes are the values or where they are. */
    bytes: Buffer;
}
/** The entries of the directory `bytes` starts with, which must hold all of them. */
export declare function readEntries(bytes: Buffer, order: ByteOrder): DirectoryEntry[];
/** The one entry of a directory for `tag`, or `null` if it has none. */
export declare function findEntry({ entries }: {
    entries: DirectoryEntry[];
}, tag: number): DirectoryEntry | null;
/** Where the values of an entry are, counted from the start of the TIFF data. */
export interface ValuePlace {
    position: number;
    length: number;
}
/** Where the values of `entry` are if they are outside it, or `null` if it holds them itself. */
export declare function placeOutsideEntry(entry: DirectoryEntry, order: ByteOrder): ValuePlace | null;
/** The bytes of the values `entry` holds itself. */
export declare function valueInEntry(entry: DirectoryEntry): Buffer;
/** Where the directory after `directory` is, or 0 if there is none. */
export declare function nextDirectoryOf(directory: Buffer, order: ByteOrder): number;
/** An entry for a tag whose values, too long to be in the entry, are at `offset`. */
export declare function entryPointingAt({ count, tag, type }: Omit<DirectoryEntry, 'bytes'>, offset: number, order: ByteOrder): Buffer;
/** A directory of `entries`, with where the next one is. */
export declare function directoryOf(entries: Buffer[], nextDirectory: number, order: ByteOrder): Buffer;
/**
 * The whole directory `directory` without the tags `removed`. It keeps its length: the entries
 * after a removed one move up, along with where the next directory is, and the room left after
 * them is zeroed. So no offset in the file has to change, which matters as some, in cameras' own
 * notes, can't be found. A long value a removed entry pointed at stays, but nothing leads to it
 * any more.
 */
export declare function withoutTags(directory: Buffer, removed: ReadonlySet<number>, order: ByteOrder): Buffer;
/** A directory of TIFF data that is all in memory, as a photo's EXIF is. */
export interface DirectoryInMemory {
    order: ByteOrder;
    /** Where it starts, at its count. */
    start: number;
    entries: DirectoryEntry[];
}
/** The directory at `start` of the TIFF data `bytes`, or `null` if its entries don't fit there. */
export declare function readDirectoryIn(bytes: Buffer, start: number, order: ByteOrder): DirectoryInMemory | null;
/**
 * The first directory of the TIFF data `bytes`, which in a photo's EXIF describes the main image,
 * or `null` if `bytes` isn't laid out as TIFF.
 */
export declare function readFirstDirectoryIn(bytes: Buffer): DirectoryInMemory | null;
/**
 * The numbers of the tags in the first directory of the TIFF data `bytes`, or `null` if `bytes`
 * isn't laid out as TIFF.
 */
export declare function readFirstDirectoryTags(bytes: Buffer): Set<number> | null;
/**
 * The TIFF data `bytes` without `removed` in its first directory, or `null` if it holds none of
 * them. It keeps its length, and nothing outside that directory moves: see `withoutTags`.
 */
export declare function withoutFirstDirectoryTags(bytes: Buffer, removed: ReadonlySet<number>): Buffer | null;
