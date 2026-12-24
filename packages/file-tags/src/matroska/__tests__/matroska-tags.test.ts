import { encodeElement, encodeVoid } from '#matroska/ebml';
import { TagsError } from '#tags-error';
import { readVideoTags, writeVideoTags } from '#video-tags';
import { bytesOf, changedBytes, copyOfFixture, fileOf } from '../../__tests__/files.ts';
import { CLUSTER, ID, INFO, keepsFrames, matroskaFile, tagsOf } from './matroska-files.ts';
import { expect, test } from 'vitest';

test('the test clip’s Tags, too big for where it is, goes at the end', async () => {
  const file = await copyOfFixture('clip.webm');
  const before = await bytesOf(file);
  await writeVideoTags(file, { rating: 3 });
  const after = await bytesOf(file);
  expect(after.length).toBeGreaterThan(before.length);
  // The SeekHead and the Void after it, 161 bytes, the Segment's size, and the old Tags' header,
  // now a Void's, are all that changed.
  expect(changedBytes(before, after)).toBeLessThan(161 + 8 + 9);
  const firstCluster = before.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
  expect(after.subarray(firstCluster, before.length)).toEqual(before.subarray(firstCluster));
  await expect(readVideoTags(file)).resolves.toEqual({
    isRatedBySite: false,
    keywords: [],
    rating: 3,
  });

  await writeVideoTags(file, { rating: 5, source: 'site' });
  await expect(readVideoTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 5 });
  await writeVideoTags(file, { rating: 2 });
  await expect(readVideoTags(file)).resolves.toMatchObject({ isRatedBySite: false, rating: 2 });
  await writeVideoTags(file, { rating: null });
  await expect(readVideoTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
});

test('site counts go in the whole-file Tag beside the rating, keeping its other tags', async () => {
  const tags = tagsOf({ RATING: '2', TITLE: 'Beach' });
  const before = matroskaFile({ children: [INFO, tags, encodeVoid(300), CLUSTER] });
  const file = await fileOf('counts.webm', before);
  const siteCounts = { countedAt: new Date('2026-12-05T14:03:00Z'), dislikeCount: 0 };
  await writeVideoTags(file, { siteCounts });
  const after = await bytesOf(file);
  expect(keepsFrames(before, after)).toBe(true);
  expect(after.includes('Beach')).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 2, siteCounts });
});

test('a Segment checked by a CRC-32 is refused, and left as it was', async () => {
  const crc = encodeElement(ID.crc32, Buffer.alloc(4));
  const before = matroskaFile({ children: [crc, INFO, encodeVoid(80), CLUSTER] });
  const file = await fileOf('checked.mkv', before);
  await expect(writeVideoTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
});

test('a decimal rating is rounded, and only the whole-file Tag counts', async () => {
  const half = await fileOf(
    'half.mkv',
    matroskaFile({ children: [tagsOf({ RATING: '3.5' }), CLUSTER] }),
  );
  await expect(readVideoTags(half)).resolves.toMatchObject({ rating: 4 });
  const track = await fileOf(
    'track.mkv',
    matroskaFile({ children: [tagsOf({ RATING: '5' }, 30), CLUSTER] }),
  );
  await expect(readVideoTags(track)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
});

test('a malformed file is refused, and left as it was', async () => {
  const before = matroskaFile({ children: [INFO, encodeVoid(80), CLUSTER] });
  before.writeUInt8(0x10, before.indexOf(INFO) + 4);
  const file = await fileOf('broken.webm', before);
  await expect(writeVideoTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
  const notMatroska = await fileOf('not.webm', Buffer.from('just some bytes'));
  await expect(readVideoTags(notMatroska)).rejects.toThrow(TagsError);
});
