import type { MatroskaChanges, MatroskaTags } from '#matroska/matroska-tags';
/** What a site counted of a file, and when. */
export interface SiteCounts {
    /** How many liked it. */
    likeCount?: number;
    /** How many disliked it. */
    dislikeCount?: number;
    /** How many times it was viewed. */
    viewCount?: number;
    /** The share of votes that were likes, from 0 to 100, which a site may give without counts. */
    approvalPercent?: number;
    /** When the site counted them, kept to the second. */
    countedAt: Date;
}
/**
 * Refuses `counts` that can't be written: a count that isn't a whole number of 0 or more, a
 * percentage outside 0–100, or a date that is missing, invalid, or outside years 0–9999, which
 * both formats' dates are limited to.
 */
export declare function refuseInvalidSiteCounts(counts: SiteCounts): void;
/** Whether `written` and `expected` are the same counts, or both none, their dates to the second. */
export declare function areSameSiteCounts(written: SiteCounts | undefined, expected: SiteCounts | undefined): boolean;
/** The site counts in the XMP `packet`, if it has a valid date for them. */
export declare function readXmpSiteCounts(packet: string): SiteCounts | undefined;
/** `packet` holding `counts`, and nothing else of the set; `null` takes them all out. */
export declare function withXmpSiteCounts(packet: string, counts: SiteCounts | null): string;
/** The site counts in a Matroska file's whole-file SimpleTags, if they have a valid date. */
export declare function readMatroskaSiteCounts(tags: MatroskaTags): SiteCounts | undefined;
/** The changes to the whole-file SimpleTags that set `counts`, or with `null` take them out. */
export declare function matroskaSiteCountChanges(counts: SiteCounts | null): MatroskaChanges;
