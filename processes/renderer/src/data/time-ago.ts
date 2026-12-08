const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * How long ago `ms` was, at `now`, such as “5 min ago” or “3 days ago”. It is rounded down so
 * the text changes seldom.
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
  return `${Math.floor(since / (24 * HOUR_MS))} days ago`;
}
