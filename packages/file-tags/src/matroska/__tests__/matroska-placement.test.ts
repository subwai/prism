import { encodeVoid, VOID_ID } from '#matroska/ebml';
import { TagsError } from '#tags-error';
import { readVideoTags, writeVideoTags } from '#video-tags';
import { bytesOf, changedBytes, fileOf } from '../../__tests__/files.ts';
import { CLUSTER, ID, INFO, keepsFrames, matroskaFile, tagsOf } from './matroska-files.ts';
import { expect, test } from 'vitest';

// Where a Matroska file's Tags goes when it changes, and that its frames stay where they were.

test('Tags with room after them is rewritten where it is, keeping its other tags', async () => {
  const tags = tagsOf({ RATING: '1', TITLE: 'Beach' });
  const before = matroskaFile({
    children: [INFO, tags, encodeVoid(40), CLUSTER],
    seek: [ID.info, ID.tags],
  });
  const file = await fileOf('room.webm', before);
  await writeVideoTags(file, { rating: 4, source: 'site' });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 4 });
  expect(after.includes(Buffer.from('Beach'))).toBe(true);
});

test('with no room anywhere else, Tags goes at the end of the Segment, which grows', async () => {
  // The Void leaves the SeekHead room to grow, but not room for Tags too.
  const before = matroskaFile({ children: [encodeVoid(16), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('append.mkv', before);
  await writeVideoTags(file, { rating: 2 });
  const after = await bytesOf(file);
  expect(after.length).toBeGreaterThan(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  // The Segment's size, and the SeekHead, which grows into the Void.
  expect(changedBytes(before, after)).toBeLessThan(40);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 2 });
});

test('Tags at the end with too little room is written anew, and the old one voided', async () => {
  const tags = tagsOf({ RATING: '1' });
  const before = matroskaFile({
    children: [encodeVoid(60), INFO, CLUSTER, tags],
    seek: [ID.info, ID.tags],
  });
  const file = await fileOf('tight.mkv', before);
  await writeVideoTags(file, { rating: 5, source: 'site' });
  const after = await bytesOf(file);
  expect(keepsFrames(before, after)).toBe(true);
  const oldTags = before.lastIndexOf(tags);
  expect(after[oldTags]).toBe(VOID_ID);
  await expect(readVideoTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 5 });
});

test('a file with no SeekHead gets its Tags in a Void before the frames', async () => {
  const before = matroskaFile({ children: [INFO, encodeVoid(80), CLUSTER] });
  const file = await fileOf('no-seekhead.webm', before);
  await writeVideoTags(file, { rating: 4 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 4 });
});

test('a recording of unknown size with no room is refused, and left as it was', async () => {
  const before = matroskaFile({ children: [INFO, CLUSTER], hasUnknownSize: true, seek: [ID.info] });
  const file = await fileOf('recording.webm', before);
  await expect(readVideoTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  await expect(writeVideoTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
});

test('with room in the Void after the SeekHead, Tags goes there and the file keeps its length', async () => {
  const before = matroskaFile({ children: [encodeVoid(200), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('void.webm', before);
  await writeVideoTags(file, { rating: 1 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 1 });
  // The SeekHead now points at Tags, which a player finds there.
  await writeVideoTags(file, { rating: 2 });
  expect((await bytesOf(file)).length).toBe(before.length);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 2 });
});

test('a rating taken out leaves its room after the SeekHead, where the next one goes', async () => {
  const before = matroskaFile({ children: [encodeVoid(200), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('again.webm', before);
  await writeVideoTags(file, { rating: 4 });
  // Taking it out leaves Voids in a row: the SeekHead's leftover room, the old Tags, and the
  // room after it, which together are the room the next Tags goes in.
  await writeVideoTags(file, { rating: null });
  await writeVideoTags(file, { rating: 2, source: 'site' });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 2 });
});

test('Tags after the SeekHead leaves it room, so a larger Tags can still go at the end', async () => {
  // The rating's Tags fits in the Void after the SeekHead, but not once site counts join it.
  const before = matroskaFile({ children: [encodeVoid(200), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('grows.webm', before);
  await writeVideoTags(file, { rating: 2, source: 'site' });
  expect((await bytesOf(file)).length).toBe(before.length);
  const siteCounts = {
    approvalPercent: 87.5,
    countedAt: new Date('2026-12-05T14:03:00Z'),
    dislikeCount: 1,
    likeCount: 12,
    viewCount: 3400,
  };
  await writeVideoTags(file, { siteCounts });
  const after = await bytesOf(file);
  expect(after.length).toBeGreaterThan(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({
    isRatedBySite: true,
    rating: 2,
    siteCounts,
  });
});

test('Tags the SeekHead already points at, moved to after it, is where the SeekHead says', async () => {
  // No room where Tags is, so it moves into the Void after the SeekHead, which points at it.
  const before = matroskaFile({
    children: [encodeVoid(200), INFO, tagsOf({ TITLE: 'Beach' }), CLUSTER],
    seek: [ID.info, ID.tags],
  });
  const file = await fileOf('moved.webm', before);
  await writeVideoTags(file, { rating: 4 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readVideoTags(file)).resolves.toMatchObject({ rating: 4 });
  expect(after.includes(Buffer.from('Beach'))).toBe(true);
});
