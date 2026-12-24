import type { ByteRange } from '#photos/photo-rating';
import { type FileTags, type TagChanges } from '#tags';
import { type PositionedFile } from '#windowed-file';
/** Whether this package reads and writes the tags of `file`, by its extension. */
export declare function canTagVideo(file: string): boolean;
/** Reads `file`'s tags with a few small reads that never reach its frames. */
export declare function readVideoTags(file: string): Promise<FileTags>;
/** An already-open video file whose tags are read or written through one handle. */
export interface OpenVideo {
    name: string;
    file: PositionedFile;
    size: number;
}
/** Reads the tags of `openFile` through its open handle, without opening a second handle. */
export declare function readOpenVideoTags({ file, name, size }: OpenVideo): Promise<FileTags>;
/**
 * Makes `changes` to an already-open video's tags through `file` (for example under the narrow
 * write lock), writing a few KB in place or at its end and reading back through the same handle.
 * Returns the byte ranges written.
 */
export declare function writeOpenVideoTags(openFile: OpenVideo & {
    changes: TagChanges;
}): Promise<ByteRange[]>;
/** Makes `changes` to `file`'s tags in place or at its end, then reads them back to check them. */
export declare function writeVideoTags(file: string, changes: TagChanges): Promise<void>;
