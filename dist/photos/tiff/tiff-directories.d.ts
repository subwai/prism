import { type ByteOrder, type DirectoryEntry } from '#photos/tiff-ifd';
import type { WindowedFile } from '#windowed-file';
/** A directory of a TIFF file. */
export interface TiffDirectory {
    /** The byte order of the whole file. */
    order: ByteOrder;
    /** Where it starts, at its count. */
    position: number;
    /** The whole of it, from its count to where the next directory is. */
    bytes: Buffer;
    entries: DirectoryEntry[];
    /** Where the next directory is, or 0 if it is the last. */
    next: number;
}
/** The directory at `position`, refused if it is empty or doesn't fit in the file. */
export declare function readDirectory(file: WindowedFile, position: number, order: ByteOrder): Promise<TiffDirectory>;
/** The directory of the TIFF's first page. Refuses a file that isn't a TIFF of up to 4 GB. */
export declare function readFirstDirectory(file: WindowedFile): Promise<TiffDirectory>;
/** The directories of the pages after `first`, refused if they lead back to one already read. */
export declare function readLaterDirectories(file: WindowedFile, first: TiffDirectory): Promise<TiffDirectory[]>;
/** The bytes of the values of `entry`, refused if they are too many or outside the file. */
export declare function readValue(file: WindowedFile, entry: DirectoryEntry, order: ByteOrder): Promise<Buffer>;
