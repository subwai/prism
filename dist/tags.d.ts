import { type SiteCounts } from '#site-counts';
import { type Stars } from '#stars';
/** Who gave a rating: the person, or the site a file came from. */
export type RatingSource = 'user' | 'site';
/** The tags a photo or video keeps in its own file. */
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
/** How tags are read or written. */
export interface TagOptions {
    /**
     * Where ExifTool is, to take over for a photo this package refuses: its path, or its name if the
     * system knows where it is. Without it, such a photo is refused.
     */
    exifTool?: string;
}
/** What a write changes in a file's tags. Omitted fields stay unchanged; `null` / `[]` removes them. */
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
/** `values` once each whatever their case, keeping the first spelling, in order. */
export declare function onceEach(values: string[]): string[];
/** Windows' percentage for `rating`, or `undefined` to leave it as it is. */
export declare function percentFor(rating: Stars | null | undefined): number | null | undefined;
/** Refuses `changes` that no file can take: a source without a rating, or impossible counts. */
export declare function refuseInvalidChanges({ rating, siteCounts, source }: TagChanges): void;
/** Whether `changes` asks for anything at all. */
export declare function hasAnyChange({ keywords, rating, siteCounts }: TagChanges): boolean;
/** Checks that `written`, the tags read back from a file, holds what `changes` wrote. */
export declare function checkWrittenTags(written: FileTags, { rating, source, keywords, siteCounts }: TagChanges): void;
