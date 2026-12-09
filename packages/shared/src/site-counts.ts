/**
 * What the site a photo or video was saved from counted of it, as whatever saved the file wrote
 * into it. Each count is missing where the file gives none.
 */
export interface SiteCountValues {
  /** How many people liked it. */
  likeCount?: number;
  /** How many times it was viewed. */
  viewCount?: number;
  /** The share of votes that were likes, from 0 to 100. */
  approvalPercent?: number;
}

/** A site's counts of a file, and when it counted them. */
export interface SiteCounts extends SiteCountValues {
  /** When the site counted them. */
  countedMs: number;
}

/**
 * The counts views sort and filter by. Likes per view is likes ÷ views, so a file has it only
 * where it has both and its views are more than 0.
 */
export const SITE_COUNTS = ['likes', 'views', 'approval', 'likesPerView'] as const;
export type SiteCount = (typeof SITE_COUNTS)[number];

/** Whether `value` is one of `SITE_COUNTS`. */
export function isSiteCount(value: unknown): value is SiteCount {
  return SITE_COUNTS.some((count) => count === value);
}

/** The value `counts` give of `count`, if they give it. */
export function siteCountOf(
  counts: SiteCountValues | undefined,
  count: SiteCount,
): number | undefined {
  switch (count) {
    case 'likes': {
      return counts?.likeCount;
    }
    case 'views': {
      return counts?.viewCount;
    }
    case 'approval': {
      return counts?.approvalPercent;
    }
    default: {
      const { likeCount, viewCount } = counts ?? {};
      return likeCount !== undefined && viewCount ? likeCount / viewCount : undefined;
    }
  }
}

/**
 * The minimums a view's filter of each count offers, as its search parameter's values, highest
 * first, in the order the search field offers them. A filter lets through what has at least
 * one of them: with several, at least the lowest.
 */
export const SITE_COUNT_MINIMUMS: Record<SiteCount, readonly string[]> = {
  approval: ['99', '95', '90', '80', '70', '50'],
  likes: ['100000', '10000', '1000', '100', '10'],
  likesPerView: ['0.2', '0.1', '0.05', '0.02', '0.01'],
  views: ['10000000', '1000000', '100000', '10000', '1000', '100'],
};

/** Whether `counts` have at least `minimum` of `count`; without the count, they don't. */
export function hasAtLeast(
  counts: SiteCountValues | undefined,
  count: SiteCount,
  minimum: string,
): boolean {
  const value = siteCountOf(counts, count);
  return value !== undefined && value >= Number(minimum);
}
