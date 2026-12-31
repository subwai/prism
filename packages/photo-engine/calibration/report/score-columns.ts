import type { ScoredCase } from '../score-case';

/** One column of scores, which the printed table and the report's page share. */
interface ScoreColumn {
  heading: string;
  /** The photo's score as text. */
  text: (result: ScoredCase) => string;
}

/** The most pixels a crop may be off by, which rounding explains. */
const ALLOWED_SIZE_DIFFERENCE = 1;

function withSign(value: number, digits = 0): string {
  const text = value.toFixed(digits);
  return value > 0 ? `+${text}` : text;
}

function sizeText({ sizeDifference: { height, width } }: ScoredCase): string {
  const isOff = Math.max(Math.abs(height), Math.abs(width)) > ALLOWED_SIZE_DIFFERENCE;
  return `${withSign(width)} × ${withSign(height)}${isOff ? ' (!)' : ''}`;
}

/** Red, green and blue in one column, as they are read together. */
function channelsText({ scores: { channels } }: ScoredCase, field: 'histogram' | 'mean'): string {
  return [channels.red, channels.green, channels.blue]
    .map((channel) => (field === 'mean' ? withSign(channel.mean, 1) : channel.histogram.toFixed(2)))
    .join(' / ');
}

export const SCORE_COLUMNS: ScoreColumn[] = [
  { heading: 'ΔE median', text: ({ scores }) => scores.colorDifference.median.toFixed(2) },
  { heading: 'ΔE 95%', text: ({ scores }) => scores.colorDifference.percentile95.toFixed(2) },
  { heading: 'SSIM', text: ({ scores }) => scores.similarity.toFixed(3) },
  { heading: 'Size off by (px)', text: sizeText },
  { heading: 'Mean R / G / B off by', text: (result) => channelsText(result, 'mean') },
  { heading: 'Histogram R / G / B', text: (result) => channelsText(result, 'histogram') },
];
