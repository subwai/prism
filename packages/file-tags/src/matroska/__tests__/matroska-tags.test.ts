import { readFileTags, type TagChanges, TagsError, writeFileTags } from '#index';
import { encodeElement, encodeVoid } from '#matroska/ebml';
import {
  bytesOf,
  changedBytes,
  copyOfFixture,
  ffprobeTags,
  fileOf,
  playbackTest,
  verifyPlayback,
} from '../../__tests__/files.ts';
import { CLUSTER, ID, INFO, keepsFrames, matroskaFile, tagsOf } from './matroska-files.ts';
import { expect, test } from 'vitest';

test('the test clip’s Tags, too big for where it is, goes at the end', async () => {
  const file = await copyOfFixture('clip.webm');
  const before = await bytesOf(file);
  await writeFileTags(file, { rating: 3 });
  const after = await bytesOf(file);
  expect(after.length).toBeGreaterThan(before.length);
  // The SeekHead and the Void after it, 161 bytes, the Segment's size, and the old Tags' header,
  // now a Void's, are all that changed.
  expect(changedBytes(before, after)).toBeLessThan(161 + 8 + 9);
  const firstCluster = before.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
  expect(after.subarray(firstCluster, before.length)).toEqual(before.subarray(firstCluster));
  await expect(readFileTags(file)).resolves.toEqual({
    isRatedBySite: false,
    keywords: [],
    rating: 3,
  });

  await writeFileTags(file, { rating: 5, source: 'site' });
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 5 });
  await writeFileTags(file, { rating: 2 });
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: false, rating: 2 });
  await writeFileTags(file, { rating: null });
  await expect(readFileTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
});

playbackTest(
  'the test clip keeps its frames, still plays, and shows players its rating and site counts',
  async () => {
    const file = await copyOfFixture('clip.webm');
    const frames = await verifyPlayback(file);
    const siteCounts = {
      approvalPercent: 87.5,
      countedAt: new Date('2026-12-05T14:03:00Z'),
      likeCount: 340,
      viewCount: 51_000,
    };
    const shownCounts = {
      SITE_APPROVAL_PERCENT: '87.5',
      SITE_COUNTED_AT: '2026-12-05 14:03:00',
      SITE_LIKE_COUNT: '340',
      SITE_VIEW_COUNT: '51000',
    };
    const writes: [TagChanges, Record<string, string>][] = [
      [{ rating: 3 }, { RATING: '3' }],
      [
        { rating: 5, source: 'site' },
        { RATING: '5', RATING_SOURCE: 'site' },
      ],
      [{ siteCounts }, { RATING: '5', RATING_SOURCE: 'site', ...shownCounts }],
      [{ rating: null }, shownCounts],
      [{ siteCounts: null }, {}],
    ];
    for (const [changes, shown] of writes) {
      await writeFileTags(file, changes);
      const [afterFrames, probed] = await Promise.all([verifyPlayback(file), ffprobeTags(file)]);
      expect(afterFrames).toEqual(frames);
      const tags = Object.entries(probed);
      const ours = tags.filter(([name]) => name.startsWith('RATING') || name.startsWith('SITE_'));
      expect(Object.fromEntries(ours)).toEqual(shown);
    }
  },
);

test('site counts go in the whole-file Tag beside the rating, keeping its other tags', async () => {
  const tags = tagsOf({ RATING: '2', TITLE: 'Beach' });
  const before = matroskaFile({ children: [INFO, tags, encodeVoid(300), CLUSTER] });
  const file = await fileOf('counts.webm', before);
  const siteCounts = { countedAt: new Date('2026-12-05T14:03:00Z'), dislikeCount: 0 };
  await writeFileTags(file, { siteCounts });
  const after = await bytesOf(file);
  expect(keepsFrames(before, after)).toBe(true);
  expect(after.includes('Beach')).toBe(true);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 2, siteCounts });
});

test('a Segment checked by a CRC-32 is refused, and left as it was', async () => {
  const crc = encodeElement(ID.crc32, Buffer.alloc(4));
  const before = matroskaFile({ children: [crc, INFO, encodeVoid(80), CLUSTER] });
  const file = await fileOf('checked.mkv', before);
  await expect(writeFileTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
});

test('a decimal rating is rounded, and only the whole-file Tag counts', async () => {
  const half = await fileOf(
    'half.mkv',
    matroskaFile({ children: [tagsOf({ RATING: '3.5' }), CLUSTER] }),
  );
  await expect(readFileTags(half)).resolves.toMatchObject({ rating: 4 });
  const track = await fileOf(
    'track.mkv',
    matroskaFile({ children: [tagsOf({ RATING: '5' }, 30), CLUSTER] }),
  );
  await expect(readFileTags(track)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
});

test('a malformed file is refused, and left as it was', async () => {
  const before = matroskaFile({ children: [INFO, encodeVoid(80), CLUSTER] });
  before.writeUInt8(0x10, before.indexOf(INFO) + 4);
  const file = await fileOf('broken.webm', before);
  await expect(writeFileTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
  const notMatroska = await fileOf('not.webm', Buffer.from('just some bytes'));
  await expect(readFileTags(notMatroska)).rejects.toThrow(TagsError);
});
