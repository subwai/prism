import { encodeElement, encodeId, encodeUnsigned, encodeVoid, parseElements, VOID_ID } from '#ebml';
import { readFileTags, type TagChanges, TagsError, writeFileTags } from '#index';
import {
  bytesOf,
  changedBytes,
  copyOfFixture,
  decodesCleanly,
  ffprobeTags,
  fileOf,
  frameChecksums,
  FRAMES,
  playbackTest,
} from './files.ts';
import { expect, test } from 'vitest';

const ID = {
  cluster: 0x1f_43_b6_75,
  crc32: 0xbf,
  ebml: 0x1a_45_df_a3,
  info: 0x15_49_a9_66,
  seek: 0x4d_bb,
  seekHead: 0x11_4d_9b_74,
  segment: 0x18_53_80_67,
  simpleTag: 0x67_c8,
  tag: 0x73_73,
  tagName: 0x45_a3,
  tagString: 0x44_87,
  tags: 0x12_54_c3_67,
  targetTypeValue: 0x68_ca,
  targets: 0x63_c0,
};

const CLUSTER = encodeElement(ID.cluster, FRAMES);
const INFO = encodeElement(ID.info, Buffer.alloc(10));

/** A Tags element with one Tag of `targetType` holding `values`. */
function tagsOf(values: Record<string, string>, targetType = 50): Buffer {
  const simpleTags = Object.entries(values).map(([name, value]) => {
    const nameElement = encodeElement(ID.tagName, Buffer.from(name));
    const valueElement = encodeElement(ID.tagString, Buffer.from(value));
    return encodeElement(ID.simpleTag, Buffer.concat([nameElement, valueElement]));
  });
  const targets = encodeElement(
    ID.targets,
    encodeElement(ID.targetTypeValue, encodeUnsigned(targetType)),
  );
  return encodeElement(ID.tags, encodeElement(ID.tag, Buffer.concat([targets, ...simpleTags])));
}

/** A SeekHead pointing at `positions`, by ID, from the Segment's data. */
function seekHeadOf(positions: [number, number][]): Buffer {
  const seeks = positions.map(([id, position]) => {
    const idElement = encodeElement(0x53_ab, encodeId(id));
    const positionElement = encodeElement(0x53_ac, encodeUnsigned(position));
    return encodeElement(ID.seek, Buffer.concat([idElement, positionElement]));
  });
  return encodeElement(ID.seekHead, Buffer.concat(seeks));
}

/**
 * A Matroska file of `children`, after a SeekHead pointing at the ones with the IDs in `seek` if
 * given. The Segment's size is given, or unknown.
 */
function matroskaFile({
  children,
  seek,
  hasUnknownSize = false,
}: {
  children: Buffer[];
  seek?: number[];
  hasUnknownSize?: boolean;
}): Buffer {
  let seekHead: Buffer = Buffer.alloc(0);
  if (seek) {
    // The SeekHead's length moves what it points at, so it is worked out twice.
    for (let pass = 0; pass < 2; pass += 1) {
      let position = seekHead.length;
      const positions: [number, number][] = [];
      for (const child of children) {
        const [element] = parseElements(child);
        if (element && seek.includes(element.id)) {
          positions.push([element.id, position]);
        }
        position += child.length;
      }
      seekHead = seekHeadOf(positions);
    }
  }
  const data = Buffer.concat([seekHead, ...children]);
  const header = encodeElement(ID.ebml, encodeElement(0x42_82, Buffer.from('webm')));
  const segment = hasUnknownSize
    ? Buffer.concat([
        encodeId(ID.segment),
        Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
        data,
      ])
    : encodeElement(ID.segment, data, 8);
  return Buffer.concat([header, segment]);
}

/** Whether `after` still holds the frames where `before` did. */
function keepsFrames(before: Buffer, after: Buffer) {
  const at = before.indexOf(FRAMES);
  return at !== -1 && after.subarray(at, at + FRAMES.length).equals(FRAMES);
}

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
    const frames = frameChecksums(file);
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
      expect(frameChecksums(file)).toEqual(frames);
      expect(decodesCleanly(file)).toBe(true);
      const tags = Object.entries(ffprobeTags(file));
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

test('Tags with room after them is rewritten where it is, keeping its other tags', async () => {
  const tags = tagsOf({ RATING: '1', TITLE: 'Beach' });
  const before = matroskaFile({
    children: [INFO, tags, encodeVoid(40), CLUSTER],
    seek: [ID.info, ID.tags],
  });
  const file = await fileOf('room.webm', before);
  await writeFileTags(file, { rating: 4, source: 'site' });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 4 });
  expect(after.includes(Buffer.from('Beach'))).toBe(true);
});

test('with no room anywhere else, Tags goes at the end of the Segment, which grows', async () => {
  // The Void leaves the SeekHead room to grow, but not room for Tags too.
  const before = matroskaFile({ children: [encodeVoid(16), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('append.mkv', before);
  await writeFileTags(file, { rating: 2 });
  const after = await bytesOf(file);
  expect(after.length).toBeGreaterThan(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  // The Segment's size, and the SeekHead, which grows into the Void.
  expect(changedBytes(before, after)).toBeLessThan(40);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 2 });
});

test('Tags at the end with too little room is written anew, and the old one voided', async () => {
  const tags = tagsOf({ RATING: '1' });
  const before = matroskaFile({
    children: [encodeVoid(60), INFO, CLUSTER, tags],
    seek: [ID.info, ID.tags],
  });
  const file = await fileOf('tight.mkv', before);
  await writeFileTags(file, { rating: 5, source: 'site' });
  const after = await bytesOf(file);
  expect(keepsFrames(before, after)).toBe(true);
  const oldTags = before.lastIndexOf(tags);
  expect(after[oldTags]).toBe(VOID_ID);
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 5 });
});

test('a file with no SeekHead gets its Tags in a Void before the frames', async () => {
  const before = matroskaFile({ children: [INFO, encodeVoid(80), CLUSTER] });
  const file = await fileOf('no-seekhead.webm', before);
  await writeFileTags(file, { rating: 4 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 4 });
});

test('a recording of unknown size with no room is refused, and left as it was', async () => {
  const before = matroskaFile({ children: [INFO, CLUSTER], hasUnknownSize: true, seek: [ID.info] });
  const file = await fileOf('recording.webm', before);
  await expect(readFileTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  await expect(writeFileTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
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

test('with room in the Void after the SeekHead, Tags goes there and the file keeps its length', async () => {
  const before = matroskaFile({ children: [encodeVoid(200), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('void.webm', before);
  await writeFileTags(file, { rating: 1 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 1 });
  // The SeekHead now points at Tags, which a player finds there.
  await writeFileTags(file, { rating: 2 });
  expect((await bytesOf(file)).length).toBe(before.length);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 2 });
});

test('a rating taken out leaves its room after the SeekHead, where the next one goes', async () => {
  const before = matroskaFile({ children: [encodeVoid(200), INFO, CLUSTER], seek: [ID.info] });
  const file = await fileOf('again.webm', before);
  await writeFileTags(file, { rating: 4 });
  // Taking it out leaves Voids in a row: the SeekHead's leftover room, the old Tags, and the
  // room after it, which together are the room the next Tags goes in.
  await writeFileTags(file, { rating: null });
  await writeFileTags(file, { rating: 2, source: 'site' });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 2 });
});
