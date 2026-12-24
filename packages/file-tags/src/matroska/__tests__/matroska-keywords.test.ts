import { encodeElement, encodeVoid } from '#matroska/ebml';
import type { TagChanges } from '#tags';
import { TagsError } from '#tags-error';
import { readOpenVideoTags, writeOpenVideoTags } from '#video-tags';
import { MemoryFile } from '../../__tests__/files.ts';
import { CLUSTER, ID, INFO, keepsFrames, matroskaFile, tagsOf } from './matroska-files.ts';
import { expect, test } from 'vitest';

const COUNTS = { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 340 };

/** A file in memory whose Tags is `tags`, with `room` bytes of Void after it. */
function fileWith(tags: Buffer, room = 300) {
  const before = matroskaFile({ children: [INFO, tags, encodeVoid(room), CLUSTER] });
  const file = new MemoryFile(before);
  const openFile = () => ({ file, name: 'clip.mkv', size: file.size });
  return {
    before,
    file,
    read: () => readOpenVideoTags(openFile()),
    write: (changes: TagChanges) => writeOpenVideoTags({ ...openFile(), changes }),
  };
}

test('keywords are added as a KEYWORDS each, keeping the file’s other tags', async () => {
  const { before, file, read, write } = fileWith(tagsOf({ TITLE: 'Holiday' }));
  await write({ keywords: ['beach', 'sea'] });
  // The very bytes: the Tag as it was, with two more SimpleTags at its end.
  const expected = tagsOf([
    ['TITLE', 'Holiday'],
    ['KEYWORDS', 'beach'],
    ['KEYWORDS', 'sea'],
  ]);
  expect(file.bytes.includes(expected)).toBe(true);
  expect(file.size).toBe(before.length);
  expect(keepsFrames(before, file.bytes)).toBe(true);
  expect((await read()).keywords).toEqual(['beach', 'sea']);
});

test('keywords are replaced by shorter and longer ones, and taken out', async () => {
  const { before, file, read, write } = fileWith(
    tagsOf({ KEYWORDS: 'beach,sea', TITLE: 'Bay' }),
    1000,
  );
  const long = Array.from({ length: 20 }, (_unused, index) => `holiday ${index}`);
  for (const keywords of [['sun'], long, ['夏の海', 'été', '🏖️ & <sand>'], []]) {
    await write({ keywords });
    expect((await read()).keywords).toEqual(keywords);
    expect(file.bytes.includes('Bay')).toBe(true);
    expect(keepsFrames(before, file.bytes)).toBe(true);
  }
  expect(file.bytes.includes(tagsOf({ TITLE: 'Bay' }))).toBe(true);
});

test('keywords, a rating and site counts go in with one write', async () => {
  const { file, read, write } = fileWith(tagsOf({ TITLE: 'Bay' }));
  await write({ keywords: ['beach'], rating: 4, siteCounts: COUNTS, source: 'site' });
  expect(file.writes).toBe(1);
  await expect(read()).resolves.toEqual({
    isRatedBySite: true,
    keywords: ['beach'],
    rating: 4,
    siteCounts: COUNTS,
  });
});

test('a lone keyword with a comma is written twice, and read once', async () => {
  const { file, read, write } = fileWith(tagsOf({ TITLE: 'Bay' }));
  await write({ keywords: ['Paris, France'] });
  const expected = tagsOf([
    ['TITLE', 'Bay'],
    ['KEYWORDS', 'Paris, France'],
    ['KEYWORDS', 'Paris, France'],
  ]);
  expect(file.bytes.includes(expected)).toBe(true);
  expect((await read()).keywords).toEqual(['Paris, France']);
});

test('a single KEYWORDS, as other programs write, is a list split at commas', async () => {
  const { read } = fileWith(tagsOf({ KEYWORDS: 'beach, sea,, Sun ,sun' }));
  expect((await read()).keywords).toEqual(['beach', 'sea', 'Sun']);
});

test('several KEYWORDS are one keyword each, never split', async () => {
  const { read } = fileWith(
    tagsOf([
      ['KEYWORDS', 'Paris, France'],
      ['TITLE', 'Bay'],
      ['KEYWORDS', 'beach'],
      ['KEYWORDS', 'Beach'],
    ]),
  );
  expect((await read()).keywords).toEqual(['Paris, France', 'beach']);
});

test('keywords replace every repeated tag, even when the first already matches', async () => {
  const { file, read, write } = fileWith(
    tagsOf([
      ['KEYWORDS', 'beach'],
      ['KEYWORDS', 'sea'],
    ]),
  );
  await write({ keywords: ['beach'] });
  expect(file.bytes.includes(tagsOf({ KEYWORDS: 'beach' }))).toBe(true);
  expect((await read()).keywords).toEqual(['beach']);
});

test('keywords of a track are neither read nor changed', async () => {
  const trackTags = tagsOf({ KEYWORDS: 'narration' }, 30);
  const { file, read, write } = fileWith(trackTags);
  expect((await read()).keywords).toEqual([]);
  await write({ keywords: ['beach'] });
  expect((await read()).keywords).toEqual(['beach']);
  expect(file.bytes.includes('narration')).toBe(true);
});

test('keywords in a Tags checked by a CRC-32 are read, but not changed', async () => {
  const [crc, tags] = [encodeElement(ID.crc32, Buffer.alloc(4)), tagsOf({ KEYWORDS: 'beach' })];
  // The Tags' header is its 4-byte ID and a 1-byte size.
  const checked = encodeElement(ID.tags, Buffer.concat([crc, tags.subarray(5)]));
  const { before, file, read, write } = fileWith(checked);
  expect((await read()).keywords).toEqual(['beach']);
  await expect(write({ keywords: ['sea'] })).rejects.toThrow(TagsError);
  expect(file.bytes).toEqual(before);
});
