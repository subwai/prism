const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// The average month and year, so a date reads the same whichever months it spans.
const YEAR_MS = 365.25 * DAY_MS;
const MONTH_MS = YEAR_MS / 12;

/** `amount` of `unit`, such as “1 month” or “4 months”. */
function amountOf(amount: number, unit: string) {
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/**
 * How long ago `ms` was, at `now`: “just now”, “5 min ago”, “5 h ago”, then in days, months and
 * years, such as “3 days ago”, “4 months ago” or “2 years ago”. It is rounded down so the text
 * changes seldom.
 */
export function timeAgo(ms: number, now: number): string {
  const since = now - ms;
  if (since < MINUTE_MS) {
    return 'just now';
  }
  if (since < HOUR_MS) {
    return `${Math.floor(since / MINUTE_MS)} min ago`;
  }
  if (since < 48 * HOUR_MS) {
    return `${Math.floor(since / HOUR_MS)} h ago`;
  }
  if (since < MONTH_MS) {
    return `${amountOf(Math.floor(since / DAY_MS), 'day')} ago`;
  }
  if (since < YEAR_MS) {
    return `${amountOf(Math.floor(since / MONTH_MS), 'month')} ago`;
  }
  return `${amountOf(Math.floor(since / YEAR_MS), 'year')} ago`;
}
