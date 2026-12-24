import type { ByteRange } from '#photos/photo-rating';
import { type SiteCounts } from '#site-counts';
import { type Stars } from '#stars';
import { type PositionedFile } from '#windowed-file';
/** Who gave a rating: the person, or the site a file came from. */
export type RatingSource = 'user' | 'site';
/** The tags a video keeps in its own file. */
export interface FileTags {
    /** Its rating, if it has one. */
    rating?: Stars;
    /** Whether the rating was a site's rather than the person's. */
    isRatedBySite: boolean;
    /** Its keywords, once each whatever their case, in the order the file gives them. */
    keywords: string[];
    /** What the site it came from counted of it, if the file says when they were counted. */
    siteCounts?: SiteCounts;
}
/** Whether this package reads and writes the tags of `file`, by its extension. */
export declare function hasTagsInFile(file: string): boolean;
/** Reads `file`'s tags with a few small reads that never reach its frames. */
export declare function readFileTags(file: string): Promise<FileTags>;
/** What `writeFileTags` changes. Omitted fields stay unchanged; `null` / `[]` removes them. */
export type TagChanges = ({
    rating: Stars | null;
    source?: RatingSource;
} | {
    rating?: undefined;
    source?: undefined;
}) & {
    keywords?: string[];
    siteCounts?: SiteCounts | null;
};
/** An already-open video file whose tags are read or written through one handle. */
export interface OpenTagFile {
    name: string;
    file: PositionedFile;
    size: number;
}
/** Reads the tags of `openFile` through its open handle, without opening a second handle. */
export declare function readFileTagsFromOpenFile({ file, name, size }: OpenTagFile): Promise<FileTags>;
/**
 * Makes `changes` to an already-open video's tags through `file` (for example under the narrow
 * write lock), writing a few KB in place or at its end and reading back through the same handle.
 * Returns the byte ranges written.
 */
export declare function writeFileTagsToOpenFile(openFile: OpenTagFile & {
    changes: TagChanges;
}): Promise<ByteRange[]>;
/** Makes `changes` to `file`'s tags in place or at its end, then reads them back to check them. */
export declare function writeFileTags(file: string, changes: TagChanges): Promise<void>;
