import {
  areSameSiteCounts,
  matroskaSiteCountChanges,
  readMatroskaSiteCounts,
  readXmpSiteCounts,
  refuseInvalidSiteCounts,
  type SiteCounts,
  withXmpSiteCounts,
} from '#site-counts';
import { TagsError } from '#tags-error';
import { emptyPacket, RATING, readValue, SITE_LIKE_COUNT, withValue } from '#xmp-packet';
import { expect, test } from 'vitest';

const COUNTED_AT = new Date('2026-12-05T14:03:00Z');

/** A packet with the site's counts under another prefix, as elements and attributes. */
function packetWith(countedAt: string, rest = '') {
  return `<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
 <rdf:Description rdf:about='' xmlns:site='https://github.com/subwai/prism/ns/site/1.0/'
  site:LikeCount='1200' ${rest}>
  <site:CountedAt>${countedAt}</site:CountedAt>
  <site:ViewCount>45000</site:ViewCount>
 </rdf:Description>
</rdf:RDF></x:xmpmeta>`;
}

test('counts are read under any prefix bound to the namespace, as attributes or elements', () => {
  expect(readXmpSiteCounts(packetWith('2026-12-05T14:03:00Z'))).toEqual({
    countedAt: COUNTED_AT,
    likeCount: 1200,
    viewCount: 45_000,
  });
});

test('the date is read as ISO 8601 or as ExifTool writes it, in UTC', () => {
  expect(readXmpSiteCounts(packetWith('2026:12:05 14:03:00Z'))?.countedAt).toEqual(COUNTED_AT);
  expect(readXmpSiteCounts(packetWith('2026-12-05T14:03:00.250Z'))?.countedAt).toEqual(COUNTED_AT);
});

test.each(['', '2026-12-05', '2026-12-05T14:03:00', '2026-02-31T10:00:00Z', 'yesterday'])(
  'without a valid date, “%s”, there are no counts',
  (countedAt) => {
    expect(readXmpSiteCounts(packetWith(countedAt))).toBeUndefined();
  },
);

test('counts that don’t parse are left out, keeping the rest', () => {
  const packet = packetWith(
    '2026-12-05T14:03:00Z',
    "site:DislikeCount='-3' site:ApprovalPercent='101'",
  ).replace('45000', '4.5e4');
  expect(readXmpSiteCounts(packet)).toEqual({ countedAt: COUNTED_AT, likeCount: 1200 });
  const decimal = packetWith('2026-12-05T14:03:00Z', "site:ApprovalPercent='87.5'");
  expect(readXmpSiteCounts(decimal)?.approvalPercent).toBe(87.5);
});

test('counts are added to a packet beside its rating, and replace the whole set', () => {
  const rated = withValue(emptyPacket(), RATING, 4);
  const counts: SiteCounts = {
    approvalPercent: 92.5,
    countedAt: new Date('2026-12-05T14:03:00.750Z'),
    dislikeCount: 10,
    likeCount: 0,
    viewCount: 9_007_199_254_740_991,
  };
  const counted = withXmpSiteCounts(rated, counts);
  expect(readValue(counted, RATING)).toBe('4');
  expect(counted).toContain("xmlns:prismSite='https://github.com/subwai/prism/ns/site/1.0/'");
  expect(counted).toContain("prismSite:CountedAt='2026-12-05T14:03:00Z'");
  expect(counted).toContain("prismSite:ViewCount='9007199254740991'");
  expect(readXmpSiteCounts(counted)).toEqual({ ...counts, countedAt: COUNTED_AT });

  const fewer = withXmpSiteCounts(counted, { countedAt: COUNTED_AT, viewCount: 3 });
  expect(readXmpSiteCounts(fewer)).toEqual({ countedAt: COUNTED_AT, viewCount: 3 });
  expect(readValue(fewer, SITE_LIKE_COUNT)).toBeUndefined();

  const none = withXmpSiteCounts(fewer, null);
  expect(readXmpSiteCounts(none)).toBeUndefined();
  expect(none).not.toMatch(/prismSite:\w+=/u);
  expect(readValue(none, RATING)).toBe('4');
});

test('counts written into a packet bound under another prefix use that prefix', () => {
  const packet = packetWith('2026:12:05 14:03:00Z');
  const counted = withXmpSiteCounts(packet, { countedAt: COUNTED_AT, likeCount: 5 });
  expect(counted).toContain('<site:CountedAt>2026-12-05T14:03:00Z</site:CountedAt>');
  expect(counted).not.toContain('prismSite');
  expect(readXmpSiteCounts(counted)).toEqual({ countedAt: COUNTED_AT, likeCount: 5 });
});

test('the same counts leave a packet as it is', () => {
  const counts = { countedAt: COUNTED_AT, likeCount: 5 };
  const counted = withXmpSiteCounts(emptyPacket(), counts);
  expect(withXmpSiteCounts(counted, counts)).toBe(counted);
  expect(withXmpSiteCounts(emptyPacket(), null)).toBe(emptyPacket());
});

test('a tiny percentage is written in plain digits', () => {
  const counted = withXmpSiteCounts(emptyPacket(), {
    approvalPercent: 1.25e-7,
    countedAt: COUNTED_AT,
  });
  expect(counted).toContain("prismSite:ApprovalPercent='0.000000125'");
  expect(readXmpSiteCounts(counted)?.approvalPercent).toBe(1.25e-7);
});

test('in Matroska, counts are SimpleTags with Matroska’s dates', () => {
  const changes = matroskaSiteCountChanges({
    approvalPercent: 50,
    countedAt: COUNTED_AT,
    likeCount: 7,
  });
  expect(changes).toEqual({
    SITE_APPROVAL_PERCENT: '50',
    SITE_COUNTED_AT: '2026-12-05 14:03:00',
    SITE_DISLIKE_COUNT: null,
    SITE_LIKE_COUNT: '7',
    SITE_VIEW_COUNT: null,
  });
  expect(Object.values(matroskaSiteCountChanges(null)).every((value) => value === null)).toBe(true);
  const values = new Map(
    Object.entries(changes).flatMap(([name, value]) => (value === null ? [] : [[name, [value]]])),
  );
  expect(readMatroskaSiteCounts(values)).toEqual({
    approvalPercent: 50,
    countedAt: COUNTED_AT,
    likeCount: 7,
  });
  // Values that don't parse are left out; without Matroska's own date there are no counts.
  values.set('SITE_LIKE_COUNT', ['many']);
  expect(readMatroskaSiteCounts(values)).toEqual({ approvalPercent: 50, countedAt: COUNTED_AT });
  values.set('SITE_COUNTED_AT', ['2026-12-05T14:03:00Z']);
  expect(readMatroskaSiteCounts(values)).toBeUndefined();
});

test.each<[string, Partial<Record<keyof SiteCounts, unknown>>]>([
  ['a negative count', { likeCount: -1 }],
  ['a fractional count', { viewCount: 1.5 }],
  ['a count too large to be exact', { dislikeCount: 2 ** 53 }],
  ['a count given as text', { likeCount: '5' }],
  ['a percentage over 100', { approvalPercent: 100.5 }],
  ['a percentage that isn’t finite', { approvalPercent: Number.NaN }],
  ['no date', { countedAt: undefined }],
  ['an invalid date', { countedAt: new Date('nope') }],
  ['a date as text', { countedAt: '2026-12-05T14:03:00Z' }],
  ['a year past 9999', { countedAt: new Date('+010000-01-01T00:00:00Z') }],
])('%s is refused', (_reason, change) => {
  const counts = { countedAt: COUNTED_AT, ...change } as SiteCounts;
  expect(() => refuseInvalidSiteCounts(counts)).toThrow(TagsError);
});

test('counts from 0, and percentages from 0 to 100, are allowed', () => {
  const counts = { approvalPercent: 0, countedAt: COUNTED_AT, likeCount: 0 };
  expect(() => refuseInvalidSiteCounts(counts)).not.toThrow();
  expect(() => refuseInvalidSiteCounts({ ...counts, approvalPercent: 100 })).not.toThrow();
});

test('counts are the same when their dates match to the second', () => {
  const counts = { countedAt: COUNTED_AT, likeCount: 1 };
  const sameSecond = new Date(COUNTED_AT.getTime() + 900);
  expect(areSameSiteCounts(counts, { ...counts, countedAt: sameSecond })).toBe(true);
  expect(areSameSiteCounts(counts, { countedAt: COUNTED_AT })).toBe(false);
});
