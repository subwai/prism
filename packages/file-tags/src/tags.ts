import { areSameSiteCounts, refuseInvalidSiteCounts, type SiteCounts } from '#site-counts';
import { percentOf, type Stars } from '#stars';
import { refuse, TagsError } from '#tags-error';

// What a file's tags are and how they may change, whatever kind of file keeps them.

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
export type TagChanges = (
  | { rating: Stars | null; source?: RatingSource }
  | { rating?: undefined; source?: undefined }
) & {
  keywords?: string[];
  siteCounts?: SiteCounts | null;
};

/** `values` once each whatever their case, keeping the first spelling, in order. */
export function onceEach(values: string[]): string[] {
  const kept = new Map<string, string>();
  for (const value of values.map((each) => each.trim()).filter((each) => each !== '')) {
    if (!kept.has(value.toLocaleLowerCase())) {
      kept.set(value.toLocaleLowerCase(), value);
    }
  }
  return [...kept.values()];
}

/** Windows' percentage for `rating`, or `undefined` to leave it as it is. */
export function percentFor(rating: Stars | null | undefined): number | null | undefined {
  return rating === undefined || rating === null ? rating : percentOf(rating);
}

/** Refuses `changes` that no file can take: a source without a rating, or impossible counts. */
export function refuseInvalidChanges({ rating, siteCounts, source }: TagChanges): void {
  if (source !== undefined && rating === undefined) {
    refuse('A rating’s source was given without a rating.');
  }
  if (siteCounts !== undefined && siteCounts !== null) {
    refuseInvalidSiteCounts(siteCounts);
  }
}

/** Whether `changes` asks for anything at all. */
export function hasAnyChange({ keywords, rating, siteCounts }: TagChanges): boolean {
  return rating !== undefined || keywords !== undefined || siteCounts !== undefined;
}

/** Checks that `written`, the tags read back from a file, holds what `changes` wrote. */
export function checkWrittenTags(
  written: FileTags,
  { rating, source, keywords, siteCounts }: TagChanges,
): void {
  const isRatingRight =
    rating === undefined ||
    (written.rating === (rating ?? undefined) &&
      written.isRatedBySite === (rating !== null && source === 'site'));
  const kept = new Set(written.keywords.map((keyword) => keyword.toLocaleLowerCase()));
  const areKeywordsRight = onceEach(keywords ?? []).every((keyword) =>
    kept.has(keyword.toLocaleLowerCase()),
  );
  const areSiteCountsRight =
    siteCounts === undefined || areSameSiteCounts(written.siteCounts, siteCounts ?? undefined);
  if (!isRatingRight || !areKeywordsRight || !areSiteCountsRight) {
    throw new TagsError('The tags didn’t read back as they were written.');
  }
}
