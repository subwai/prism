import { SITE_COUNTS, type SiteCount } from '@prism/shared';

// Site counts are what the site a photo or video was saved from counted of it, such as its
// likes and views.

/** What each count is called, in a sort's or filter's label. */
export const SITE_COUNT_LABELS: Record<SiteCount, string> = {
  approval: 'Approval',
  likes: 'Likes',
  likesPerView: 'Likes per View',
  views: 'Views',
};

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** `amount` of a thing called `one`, or `many` of them, such as “1 like” or “2,000 likes”. */
function amountOf(amount: number, one: string, many: string) {
  return `${number.format(amount)} ${amount === 1 ? one : many}`;
}

/**
 * A value of `count` as it reads: “2,000 likes”, “51,000 views”, “87.5% approval”, and likes per
 * view as likes per 100 views, “4.5 likes per 100 views”, as a fraction of one reads poorly.
 */
export function formatSiteCount(count: SiteCount, value: number): string {
  switch (count) {
    case 'likes': {
      return amountOf(value, 'like', 'likes');
    }
    case 'views': {
      return amountOf(value, 'view', 'views');
    }
    case 'approval': {
      return `${number.format(value)}% approval`;
    }
    default: {
      return `${amountOf(value * 100, 'like', 'likes')} per 100 views`;
    }
  }
}

/** How a filter's minimum of `count` reads, such as “≥ 10,000 views”. */
export function siteCountMinimumLabel(count: SiteCount, minimum: string): string {
  return `≥ ${formatSiteCount(count, Number(minimum))}`;
}

/** Each count's minimums, labelled as they read. */
export const SITE_COUNT_MINIMUM_LABELS = Object.fromEntries(
  SITE_COUNTS.map((count) => [count, (minimum: string) => siteCountMinimumLabel(count, minimum)]),
) as Record<SiteCount, (minimum: string) => string>;
