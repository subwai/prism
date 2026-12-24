import type { MatroskaChanges, MatroskaTags } from '#matroska/matroska-tags';
import { refuse } from '#tags-error';
import {
  type Property,
  readValue,
  SITE_APPROVAL_PERCENT,
  SITE_COUNTED_AT,
  SITE_DISLIKE_COUNT,
  SITE_LIKE_COUNT,
  SITE_VIEW_COUNT,
  withValue,
} from '#xmp-packet';

// What the site a file came from counted of it, such as its likes and views, so that files can
// be sorted and filtered by them. Whatever saved a file from a site may write them, and Prism
// reads them: in XMP under Prism's own namespace, and in Matroska as SimpleTags beside the
// rating.
//
// They are written and taken out as one set, so a file never mixes the counts of two visits.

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

type Field = keyof SiteCounts;

/** The fields that are whole numbers of people or views. */
const COUNT_FIELDS = ['likeCount', 'dislikeCount', 'viewCount'] as const;

/** Where each field is kept: its XMP property, and its Matroska SimpleTag. */
const PLACES: Record<Field, { xmp: Property; matroska: string }> = {
  approvalPercent: { matroska: 'SITE_APPROVAL_PERCENT', xmp: SITE_APPROVAL_PERCENT },
  countedAt: { matroska: 'SITE_COUNTED_AT', xmp: SITE_COUNTED_AT },
  dislikeCount: { matroska: 'SITE_DISLIKE_COUNT', xmp: SITE_DISLIKE_COUNT },
  likeCount: { matroska: 'SITE_LIKE_COUNT', xmp: SITE_LIKE_COUNT },
  viewCount: { matroska: 'SITE_VIEW_COUNT', xmp: SITE_VIEW_COUNT },
};
const FIELDS = Object.keys(PLACES) as Field[];

/**
 * A date as XMP keeps it, in UTC: `2026-12-05T14:03:00Z`, or as ExifTool writes it,
 * `2026:12:05 14:03:00Z`. Files exist with either.
 */
const XMP_DATE =
  /^(?<year>\d{4})[-:](?<month>\d{2})[-:](?<day>\d{2})[T ](?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?Z$/u;
/** A date as Matroska keeps it, in UTC: `2026-12-05 14:03:00`. */
const MATROSKA_DATE =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?$/u;

/** A date to the second, as `2026-12-05T14:03:00`, in UTC. */
function isoSeconds(date: Date): string {
  return date.toISOString().slice(0, 19);
}

/** How each format writes a date: XMP as `2026-12-05T14:03:00Z`, Matroska `2026-12-05 14:03:00`. */
const writeXmpDate = (date: Date) => `${isoSeconds(date)}Z`;
const writeMatroskaDate = (date: Date) => isoSeconds(date).replace('T', ' ');

/** The date `text` gives in the form `pattern` finds, or `undefined` if it is no real date. */
function dateFrom(text: string | undefined, pattern: RegExp): Date | undefined {
  const parts = pattern.exec(text?.trim() ?? '')?.groups;
  if (!parts) {
    return undefined;
  }
  const { year, month, day, hour, minute, second } = parts;
  const written = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const date = new Date(`${written}Z`);
  // A date that doesn't exist, such as 31 February, is invalid or reads back as another day.
  return !Number.isNaN(date.getTime()) && isoSeconds(date) === written ? date : undefined;
}

/** The count `text` gives in plain digits, or `undefined` if it gives none. */
function countFrom(text: string | undefined): number | undefined {
  const trimmed = text?.trim() ?? '';
  const count = Number(trimmed);
  return /^\d+$/u.test(trimmed) && Number.isSafeInteger(count) ? count : undefined;
}

/** The percentage `text` gives, from 0 to 100 with an optional `.` decimal, or `undefined`. */
function percentFrom(text: string | undefined): number | undefined {
  const trimmed = text?.trim() ?? '';
  const percent = Number(trimmed);
  return /^\d+(?:\.\d+)?$/u.test(trimmed) && percent <= 100 ? percent : undefined;
}

/**
 * `value` in plain decimal digits. JavaScript writes numbers under a millionth with an exponent,
 * such as `1e-7`, which neither XMP nor Matroska readers expect, so those are spelled out.
 */
function decimalText(value: number): string {
  const text = String(value);
  const exponent = /^(?<digit>\d)(?:\.(?<rest>\d+))?e-(?<places>\d+)$/u.exec(text)?.groups;
  if (!exponent) {
    return text;
  }
  const { digit = '', rest = '', places = '0' } = exponent;
  return `0.${'0'.repeat(Number(places) - 1)}${digit}${rest}`;
}

/** `value` in plain decimal digits, or `null` if there is none. */
function numberText(value: number | undefined): string | null {
  return value === undefined ? null : decimalText(value);
}

/** Each field of `counts` as text, its date as `writeDate` writes it; `null` for what it lacks. */
function textsOf(
  counts: SiteCounts | null,
  writeDate: (date: Date) => string,
): Record<Field, string | null> {
  return {
    approvalPercent: numberText(counts?.approvalPercent),
    countedAt: counts ? writeDate(counts.countedAt) : null,
    dislikeCount: numberText(counts?.dislikeCount),
    likeCount: numberText(counts?.likeCount),
    viewCount: numberText(counts?.viewCount),
  };
}

/**
 * The counts that `textOf` gives for each field, with dates in the form `datePattern` finds.
 * Values that don't parse are left out; without a date, there are no counts at all, since counts
 * that can't be dated can't be compared.
 */
function countsFrom(
  textOf: (field: Field) => string | undefined,
  datePattern: RegExp,
): SiteCounts | undefined {
  const countedAt = dateFrom(textOf('countedAt'), datePattern);
  if (!countedAt) {
    return undefined;
  }
  const counts: SiteCounts = { countedAt };
  for (const field of COUNT_FIELDS) {
    const count = countFrom(textOf(field));
    if (count !== undefined) {
      counts[field] = count;
    }
  }
  const approvalPercent = percentFrom(textOf('approvalPercent'));
  return approvalPercent === undefined ? counts : { ...counts, approvalPercent };
}

/**
 * Refuses `counts` that can't be written: a count that isn't a whole number of 0 or more, a
 * percentage outside 0–100, or a date that is missing, invalid, or outside years 0–9999, which
 * both formats' dates are limited to.
 */
export function refuseInvalidSiteCounts(counts: SiteCounts): void {
  for (const field of COUNT_FIELDS) {
    const count: unknown = counts[field];
    if (count !== undefined && !(Number.isSafeInteger(count) && Number(count) >= 0)) {
      refuse(`The site’s \`${field}\` isn’t a whole number of 0 or more.`);
    }
  }
  const percent: unknown = counts.approvalPercent;
  const isPercent = Number.isFinite(percent) && Number(percent) >= 0 && Number(percent) <= 100;
  if (percent !== undefined && !isPercent) {
    refuse('The site’s `approvalPercent` isn’t a number from 0 to 100.');
  }
  const date: unknown = counts.countedAt;
  const year = date instanceof Date ? date.getUTCFullYear() : Number.NaN;
  if (!(year >= 0 && year <= 9999)) {
    refuse('The site’s counts don’t say when they were counted, as a valid date.');
  }
}

/** Whether `written` and `expected` are the same counts, or both none, their dates to the second. */
export function areSameSiteCounts(
  written: SiteCounts | undefined,
  expected: SiteCounts | undefined,
): boolean {
  const writtenTexts = textsOf(written ?? null, writeXmpDate);
  const expectedTexts = textsOf(expected ?? null, writeXmpDate);
  return FIELDS.every((field) => writtenTexts[field] === expectedTexts[field]);
}

/** The site counts in the XMP `packet`, if it has a valid date for them. */
export function readXmpSiteCounts(packet: string): SiteCounts | undefined {
  return countsFrom((field) => readValue(packet, PLACES[field].xmp), XMP_DATE);
}

/** `packet` holding `counts`, and nothing else of the set; `null` takes them all out. */
export function withXmpSiteCounts(packet: string, counts: SiteCounts | null): string {
  const texts = textsOf(counts, writeXmpDate);
  let edited = packet;
  for (const field of FIELDS) {
    edited = withValue(edited, PLACES[field].xmp, texts[field]);
  }
  return edited;
}

/** The site counts in a Matroska file's whole-file SimpleTags, if they have a valid date. */
export function readMatroskaSiteCounts(tags: MatroskaTags): SiteCounts | undefined {
  return countsFrom((field) => tags.get(PLACES[field].matroska)?.[0], MATROSKA_DATE);
}

/** The changes to the whole-file SimpleTags that set `counts`, or with `null` take them out. */
export function matroskaSiteCountChanges(counts: SiteCounts | null): MatroskaChanges {
  const texts = textsOf(counts, writeMatroskaDate);
  return Object.fromEntries(
    FIELDS.map((field) => {
      const text = texts[field];
      return [PLACES[field].matroska, text === null ? [] : [text]];
    }),
  );
}
