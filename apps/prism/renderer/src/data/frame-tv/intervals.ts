import { FRAME_TV_INTERVALS, type FrameTVInterval } from '@prism/shared';

// In order of length, not of their digits.
/* oxlint-disable sort-keys */
const LABELS: Record<FrameTVInterval, string> = {
  5: '5 minutes',
  15: '15 minutes',
  30: '30 minutes',
  60: 'hour',
  180: '3 hours',
  1440: 'day',
};
/* oxlint-enable sort-keys */

/** How long each photo stays, as it reads after "every", such as "15 minutes" or "hour". */
export function intervalLabel(interval: FrameTVInterval): string {
  return LABELS[interval];
}

/** The intervals to choose from, as a select takes them, whose values are text. */
export const INTERVAL_OPTIONS = FRAME_TV_INTERVALS.map((interval) => ({
  label: `New photo every ${LABELS[interval]}`,
  value: String(interval),
}));

/** The interval a select's `value` stands for. */
export function intervalOf(value: string): FrameTVInterval {
  return FRAME_TV_INTERVALS.find((interval) => String(interval) === value) ?? 15;
}
