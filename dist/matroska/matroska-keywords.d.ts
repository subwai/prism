import type { MatroskaChanges, MatroskaTags } from '#matroska/matroska-tags';
/**
 * The keywords in a file's whole-file SimpleTags, as the file gives them: a lone keyword with a
 * comma comes twice.
 */
export declare function readMatroskaKeywords(tags: MatroskaTags): string[];
/** The change to the whole-file SimpleTags that sets `keywords`, or takes them out if empty. */
export declare function matroskaKeywordChanges(keywords: string[]): MatroskaChanges;
/**
 * Refuses `keywords` a Matroska file can't hold. A string in the file is UTF-8 and ends at its
 * first NUL. Half of a surrogate pair, such as an emoji cut in two, has no UTF-8 form.
 */
export declare function refuseInvalidMatroskaKeywords(keywords: string[]): void;
