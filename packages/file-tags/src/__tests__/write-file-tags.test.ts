import { readFileTags, type SiteCounts, TagsError, writeFileTags } from '#index';
import { parseBoxes } from '#quicktime/iso-bmff';
import { bytesOf, changedBytes, copyOfFixture } from './files.ts';
import { stat } from 'node:fs/promises';
import { expect, test } from 'vitest';

/** The file's bytes and modification time, to check that a call wrote nothing. */
async function snapshotOf(file: string) {
  return { bytes: await bytesOf(file), modifiedMs: (await stat(file)).mtimeMs };
}

test('a rating and keywords go in with one edit, copying moov once', async () => {
  const file = await copyOfFixture('clip.mp4');
  const before = await bytesOf(file);
  await writeFileTags(file, { keywords: ['beach', 'sea'], rating: 4, source: 'site' });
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
  await expect(readFileTags(file)).resolves.toEqual({
    isRatedBySite: true,
    keywords: ['beach', 'sea'],
    rating: 4,
  });
});

test.each(['clip.mp4', 'clip.webm'])(
  'a call that changes nothing writes nothing: %s',
  async (name) => {
    const file = await copyOfFixture(name);
    const untouched = await snapshotOf(file);
    await writeFileTags(file, {});
    await writeFileTags(file, { rating: null });
    expect(await snapshotOf(file)).toEqual(untouched);

    await writeFileTags(file, { rating: 3 });
    const rated = await snapshotOf(file);
    await writeFileTags(file, { rating: 3 });
    expect(await snapshotOf(file)).toEqual(rated);
  },
);

test('keywords already there are not written again', async () => {
  const file = await copyOfFixture('clip.mp4');
  await writeFileTags(file, { keywords: ['beach'], rating: 2 });
  const tagged = await snapshotOf(file);
  await writeFileTags(file, { keywords: ['beach'], rating: 2 });
  expect(await snapshotOf(file)).toEqual(tagged);
});

test('a source without a rating is refused, and nothing written', async () => {
  const file = await copyOfFixture('clip.mp4');
  const untouched = await snapshotOf(file);
  // @ts-expect-error -- The types allow a source only alongside a rating.
  await expect(writeFileTags(file, { source: 'site' })).rejects.toThrow(TagsError);
  expect(await snapshotOf(file)).toEqual(untouched);
});

test('keywords for a WebM file are refused, with the rating beside them, and nothing written', async () => {
  const file = await copyOfFixture('clip.webm');
  const untouched = await snapshotOf(file);
  await expect(writeFileTags(file, { keywords: ['beach'], rating: 3 })).rejects.toThrow(TagsError);
  expect(await snapshotOf(file)).toEqual(untouched);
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
    const file = await copyOfFixture(name);
    await writeFileTags(file, { siteCounts: COUNTS });
    await expect(readFileTags(file)).resolves.toEqual({
      isRatedBySite: false,
      keywords: [],
      siteCounts: COUNTS,
    });
    // A count left out is taken out of the file.
    await writeFileTags(file, { siteCounts: { countedAt: COUNTED_AT, viewCount: 52_000 } });
    expect((await readFileTags(file)).siteCounts).toEqual({
      countedAt: COUNTED_AT,
      viewCount: 52_000,
    });
    await writeFileTags(file, { siteCounts: null });
    await expect(readFileTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'ratings never touch the site counts, nor the counts the rating: %s',
  async (name) => {
    const file = await copyOfFixture(name);
    await writeFileTags(file, { rating: 3, siteCounts: COUNTS });
    await writeFileTags(file, { rating: 5, source: 'site' });
    await writeFileTags(file, { rating: null });
    expect((await readFileTags(file)).siteCounts).toEqual(COUNTS);
    await writeFileTags(file, { rating: 2 });
    await writeFileTags(file, { siteCounts: null });
    await expect(readFileTags(file)).resolves.toEqual({
      isRatedBySite: false,
      keywords: [],
      rating: 2,
    });
  },
);

test('keywords never touch the site counts', async () => {
  const file = await copyOfFixture('clip.mp4');
  await writeFileTags(file, { siteCounts: COUNTS });
  await writeFileTags(file, { keywords: ['beach'] });
  await writeFileTags(file, { keywords: [] });
  expect((await readFileTags(file)).siteCounts).toEqual(COUNTS);
});

test('counts and a rating go in with one edit, copying moov once', async () => {
  const file = await copyOfFixture('clip.mp4');
  const before = await bytesOf(file);
  await writeFileTags(file, { rating: 4, siteCounts: COUNTS });
  const after = await bytesOf(file);
  expect(parseBoxes(after).map(({ type }) => type)).toEqual([
    'ftyp',
    'free',
    'free',
    'mdat',
    'uuid',
    'moov',
  ]);
  expect(changedBytes(before, after)).toBeLessThanOrEqual(4);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 4, siteCounts: COUNTS });
});

test.each(['clip.mp4', 'clip.webm'])(
  'the same counts, or none taken out of a file without any, write nothing: %s',
  async (name) => {
    const file = await copyOfFixture(name);
    const untouched = await snapshotOf(file);
    await writeFileTags(file, { siteCounts: null });
    expect(await snapshotOf(file)).toEqual(untouched);

    await writeFileTags(file, { siteCounts: COUNTS });
    const counted = await snapshotOf(file);
    // Kept to the second, so a date a few milliseconds later is the same.
    const sameSecond = new Date(COUNTED_AT.getTime() + 500);
    await writeFileTags(file, { siteCounts: { ...COUNTS, countedAt: sameSecond } });
    expect(await snapshotOf(file)).toEqual(counted);
  },
);

test.each(['clip.mp4', 'clip.webm'])(
  'invalid counts are refused, with the rating beside them, and nothing written: %s',
  async (name) => {
    const file = await copyOfFixture(name);
    const untouched = await snapshotOf(file);
    const invalid = [
      { ...COUNTS, likeCount: -1 },
      { ...COUNTS, viewCount: 2.5 },
      { ...COUNTS, approvalPercent: 120 },
      { ...COUNTS, countedAt: new Date(Number.NaN) },
      { likeCount: 3 } as SiteCounts,
    ];
    for (const siteCounts of invalid) {
      await expect(writeFileTags(file, { rating: 3, siteCounts })).rejects.toThrow(TagsError);
    }
    expect(await snapshotOf(file)).toEqual(untouched);
  },
);
