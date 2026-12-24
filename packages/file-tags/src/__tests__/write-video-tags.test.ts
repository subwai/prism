import { parseBoxes } from '#iso-bmff';
import type { SiteCounts } from '#site-counts';
import type { TagChanges } from '#tags';
import { TagsError } from '#tags-error';
import { readOpenVideoTags, readVideoTags, writeOpenVideoTags, writeVideoTags } from '#video-tags';
import { bytesOf, changedBytes, copyOfFixture, memoryFixture } from './files.ts';
import { expect, test } from 'vitest';

async function openMemory(name: string) {
  const { file, openFile } = await memoryFixture(name);
  return {
    bytes: () => Buffer.from(file.bytes),
    read: () => readOpenVideoTags(openFile()),
    snapshot: () => ({ bytes: Buffer.from(file.bytes), writes: file.writes }),
    write: (changes: TagChanges) => writeOpenVideoTags({ ...openFile(), changes }),
  };
}

test('a rating and keywords go in with one edit on disk, copying moov once', async () => {
  const file = await copyOfFixture('clip.mp4');
  const before = await bytesOf(file);
  await writeVideoTags(file, { keywords: ['beach', 'sea'], rating: 4, source: 'site' });
  const after = await bytesOf(file);
  // The old `moov` becomes a `free` box, and one new `moov` and one XMP box are added.
  expect(parseBoxes(after).map(({ type }) => type)).toEqual([
    'ftyp',
    'free',
    'free',
    'mdat',
    'uuid',
    'moov',
  ]);
  expect(changedBytes(before, after)).toBeLessThanOrEqual(4);
  await expect(readVideoTags(file)).resolves.toEqual({
    isRatedBySite: true,
    keywords: ['beach', 'sea'],
    rating: 4,
  });
});

test.each(['clip.mp4', 'clip.webm'])(
  'a call that changes nothing writes nothing: %s',
  async (name) => {
    const media = await openMemory(name);
    const untouched = media.snapshot();
    await media.write({});
    await media.write({ rating: null });
    expect(media.snapshot()).toEqual(untouched);

    await media.write({ rating: 3 });
    const rated = media.snapshot();
    await media.write({ rating: 3 });
    expect(media.snapshot()).toEqual(rated);
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'keywords already there are not written again: %s',
  async (name) => {
    const media = await openMemory(name);
    const untouched = media.snapshot();
    await media.write({ keywords: [] });
    expect(media.snapshot()).toEqual(untouched);

    await media.write({ keywords: ['beach', 'sea'], rating: 2 });
    const tagged = media.snapshot();
    await media.write({ keywords: ['beach', 'sea'], rating: 2 });
    expect(media.snapshot()).toEqual(tagged);
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'keywords are kept once each whatever their case, without blank ones: %s',
  async (name) => {
    const media = await openMemory(name);
    await media.write({ keywords: ['Beach', ' beach ', '', 'sea'] });
    expect((await media.read()).keywords).toEqual(['Beach', 'sea']);
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'a keyword keeps its comma, alone or among others, and is not written again: %s',
  async (name) => {
    const media = await openMemory(name);
    for (const keywords of [['Paris, France'], ['beach', 'Paris, France'], ['Paris, France']]) {
      await media.write({ keywords });
      expect((await media.read()).keywords).toEqual(keywords);
      const tagged = media.snapshot();
      await media.write({ keywords });
      expect(media.snapshot()).toEqual(tagged);
    }
  },
);

test('a source without a rating is refused, and nothing written', async () => {
  const media = await openMemory('clip.mp4');
  const untouched = media.snapshot();
  // @ts-expect-error -- The types allow a source only alongside a rating.
  await expect(media.write({ source: 'site' })).rejects.toThrow(TagsError);
  expect(media.snapshot()).toEqual(untouched);
});

test('a keyword a WebM file can’t hold is refused, with the rating beside it, and nothing written', async () => {
  const media = await openMemory('clip.webm');
  const untouched = media.snapshot();
  // One with a NUL, and one ending in half an emoji.
  for (const keyword of ['sea\0side', 'sun \uD83C']) {
    await expect(media.write({ keywords: ['beach', keyword], rating: 3 })).rejects.toThrow(
      TagsError,
    );
  }
  expect(media.snapshot()).toEqual(untouched);
});

const COUNTED_AT = new Date('2026-12-05T14:03:00Z');
const COUNTS: SiteCounts = {
  approvalPercent: 87.5,
  countedAt: COUNTED_AT,
  dislikeCount: 12,
  likeCount: 340,
  viewCount: 51_000,
};

test.each(['clip.mp4', 'clip.webm'])(
  'site counts are written, replaced as a set, and taken out: %s',
  async (name) => {
    const media = await openMemory(name);
    await media.write({ siteCounts: COUNTS });
    await expect(media.read()).resolves.toEqual({
      isRatedBySite: false,
      keywords: [],
      siteCounts: COUNTS,
    });
    // A count left out is taken out of the file.
    await media.write({ siteCounts: { countedAt: COUNTED_AT, viewCount: 52_000 } });
    expect((await media.read()).siteCounts).toEqual({
      countedAt: COUNTED_AT,
      viewCount: 52_000,
    });
    await media.write({ siteCounts: null });
    await expect(media.read()).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'ratings never touch the site counts, nor the counts the rating: %s',
  async (name) => {
    const media = await openMemory(name);
    await media.write({ rating: 3, siteCounts: COUNTS });
    await media.write({ rating: 5, source: 'site' });
    await media.write({ rating: null });
    expect((await media.read()).siteCounts).toEqual(COUNTS);
    await media.write({ rating: 2 });
    await media.write({ siteCounts: null });
    await expect(media.read()).resolves.toEqual({
      isRatedBySite: false,
      keywords: [],
      rating: 2,
    });
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'keywords never touch the rating or site counts, nor those the keywords: %s',
  async (name) => {
    const media = await openMemory(name);
    await media.write({ rating: 4, siteCounts: COUNTS });
    await media.write({ keywords: ['beach'] });
    await media.write({ rating: 5 });
    const tagged = { isRatedBySite: false, rating: 5, siteCounts: COUNTS };
    await expect(media.read()).resolves.toEqual({ ...tagged, keywords: ['beach'] });
    await media.write({ keywords: [] });
    await expect(media.read()).resolves.toEqual({ ...tagged, keywords: [] });
  },
);

test('counts and a rating go in with one edit, copying moov once', async () => {
  const media = await openMemory('clip.mp4');
  const before = media.bytes();
  await media.write({ rating: 4, siteCounts: COUNTS });
  const after = media.bytes();
  expect(parseBoxes(after).map(({ type }) => type)).toEqual([
    'ftyp',
    'free',
    'free',
    'mdat',
    'uuid',
    'moov',
  ]);
  expect(changedBytes(before, after)).toBeLessThanOrEqual(4);
  await expect(media.read()).resolves.toMatchObject({ rating: 4, siteCounts: COUNTS });
});

test.each(['clip.mp4', 'clip.webm'])(
  'the same counts, or none taken out of a file without any, write nothing: %s',
  async (name) => {
    const media = await openMemory(name);
    const untouched = media.snapshot();
    await media.write({ siteCounts: null });
    expect(media.snapshot()).toEqual(untouched);

    await media.write({ siteCounts: COUNTS });
    const counted = media.snapshot();
    // Kept to the second, so a date a few milliseconds later is the same.
    const sameSecond = new Date(COUNTED_AT.getTime() + 500);
    await media.write({ siteCounts: { ...COUNTS, countedAt: sameSecond } });
    expect(media.snapshot()).toEqual(counted);
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'invalid counts are refused, with the rating beside them, and nothing written: %s',
  async (name) => {
    const media = await openMemory(name);
    const untouched = media.snapshot();
    const invalid = [
      { ...COUNTS, likeCount: -1 },
      { ...COUNTS, viewCount: 2.5 },
      { ...COUNTS, approvalPercent: 120 },
      { ...COUNTS, countedAt: new Date(Number.NaN) },
      { likeCount: 3 } as SiteCounts,
    ];
    for (const siteCounts of invalid) {
      await expect(media.write({ rating: 3, siteCounts })).rejects.toThrow(TagsError);
    }
    expect(media.snapshot()).toEqual(untouched);
  },
);
