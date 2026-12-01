import { readFileTags, TagsError, writeFileTags } from '#index';
import { parseBoxes } from '#iso-bmff';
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
