import { readFileTags, type TagChanges, TagsError, writeFileTags } from '#index';
import { encodeBox, parseBoxes } from '#quicktime/iso-bmff';
import { readQuickTimeTags } from '#quicktime/quicktime-tags';
import {
  CATEGORY,
  encodeXtra,
  readNumber,
  SHARED_USER_RATING,
  withNumber,
  withStrings,
} from '#quicktime/xtra-box';
import { WindowedFile } from '#windowed-file';
import { encodePacket, encodePacketWithRoom, RATING, RATING_PERCENT, readValue } from '#xmp-packet';
import {
  bytesOf,
  changedBytes,
  copyOfFixture,
  decodesCleanly,
  fileOf,
  frameChecksums,
  FRAMES,
  playbackTest,
} from '../../__tests__/files.ts';
import { open } from 'node:fs/promises';
import { expect, test } from 'vitest';

const XMP_UUID = 'BE7ACFCB97A942E89C71999491E3AFAC';

/** A packet with a rating, as ExifTool writes one, and no whitespace to spare. */
const RATED_PACKET = `<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'><rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/'><xmp:Rating>2</xmp:Rating></rdf:Description></rdf:RDF></x:xmpmeta>`;

/** The boxes of a small QuickTime file: `ftyp`, `moov` with `udta` if given, then the rest. */
function quickTimeFile({
  udta,
  top = [encodeBox('mdat', FRAMES)],
}: {
  udta?: Buffer[];
  top?: Buffer[];
}): Buffer {
  const mvhd = encodeBox('mvhd', Buffer.alloc(100));
  const udtaBox = udta ? [encodeBox('udta', Buffer.concat(udta))] : [];
  const moov = encodeBox('moov', Buffer.concat([mvhd, ...udtaBox]));
  return Buffer.concat([encodeBox('ftyp', Buffer.from('isom\0\0\0\0')), moov, ...top]);
}

/** The top-level box types of `bytes`. */
function topTypes(bytes: Buffer) {
  return parseBoxes(bytes).map(({ type }) => type);
}

/** Whether `after` still holds the frames where `before` did. */
function keepsFrames(before: Buffer, after: Buffer) {
  const at = before.indexOf(FRAMES);
  return at !== -1 && after.subarray(at, at + FRAMES.length).equals(FRAMES);
}

/** The XMP packet and Xtra entries of `file`. */
async function tagsOf(file: string) {
  const handle = await open(file, 'r');
  try {
    return await readQuickTimeTags(new WindowedFile(handle, (await handle.stat()).size));
  } finally {
    await handle.close();
  }
}

test('the test clip is rated in its file, with only its tags changed', async () => {
  const file = await copyOfFixture('clip.mp4');
  const before = await bytesOf(file);
  await writeFileTags(file, { rating: 4 });
  await expect(readFileTags(file)).resolves.toEqual({
    isRatedBySite: false,
    keywords: [],
    rating: 4,
  });
  const after = await bytesOf(file);
  const mdat = parseBoxes(before).find(({ type }) => type === 'mdat');
  expect(after.subarray(mdat?.start, mdat?.end)).toEqual(before.subarray(mdat?.start, mdat?.end));
  // The old `moov` becomes a `free` box: four bytes of its type.
  expect(changedBytes(before, after)).toBeLessThanOrEqual(4);
  const { xtra } = await tagsOf(file);
  expect(readNumber(xtra, SHARED_USER_RATING)).toBe(75);

  // Rated again, everything fits where it is.
  const rated = await bytesOf(file);
  await writeFileTags(file, { rating: null });
  const unrated = await bytesOf(file);
  expect(unrated.length).toBe(rated.length);
  await expect(readFileTags(file)).resolves.toEqual({ isRatedBySite: false, keywords: [] });
  expect(readNumber((await tagsOf(file)).xtra, SHARED_USER_RATING)).toBeUndefined();

  // Rated once more, its Xtra box goes back in the space it left.
  await writeFileTags(file, { rating: 2 });
  expect((await bytesOf(file)).length).toBe(rated.length);
  await expect(readFileTags(file)).resolves.toMatchObject({ rating: 2 });
});

playbackTest(
  'the test clip keeps its frames, and still plays, through every kind of write',
  async () => {
    const file = await copyOfFixture('clip.mp4');
    const frames = frameChecksums(file);
    const writes: TagChanges[] = [
      { rating: 4 },
      { rating: null },
      { rating: 2, source: 'site' },
      { keywords: ['Beach', 'Summer'] },
      { siteCounts: { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 12 } },
      { rating: 5, siteCounts: null },
    ];
    for (const changes of writes) {
      await writeFileTags(file, changes);
      expect(frameChecksums(file)).toEqual(frames);
      expect(decodesCleanly(file)).toBe(true);
    }
  },
);

test('XMP after the frames, with room, is rewritten where it is', async () => {
  const xtra = encodeBox('Xtra', encodeXtra(withNumber([], SHARED_USER_RATING, 25)));
  const uuid = encodeBox('uuid', encodePacketWithRoom(RATED_PACKET), XMP_UUID);
  const before = quickTimeFile({ top: [encodeBox('mdat', FRAMES), uuid], udta: [xtra] });
  const file = await fileOf('after.mp4', before);
  await writeFileTags(file, { rating: 5 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(keepsFrames(before, after)).toBe(true);
  expect((await readFileTags(file)).rating).toBe(5);
  expect(readNumber((await tagsOf(file)).xtra, SHARED_USER_RATING)).toBe(99);
});

test('XMP only in moov/udta/XMP_ is read, and rewritten there when it fits', async () => {
  const xtra = encodeBox('Xtra', encodeXtra(withNumber([], SHARED_USER_RATING, 25)));
  const xmp = encodeBox('XMP_', encodePacketWithRoom(RATED_PACKET));
  const before = quickTimeFile({ udta: [xmp, xtra] });
  const file = await fileOf('apple.mov', before);
  expect((await readFileTags(file)).rating).toBe(2);
  await writeFileTags(file, { rating: 3 });
  const after = await bytesOf(file);
  expect(after.length).toBe(before.length);
  expect(topTypes(after)).toEqual(['ftyp', 'moov', 'mdat']);
  expect((await readFileTags(file)).rating).toBe(3);
});

test('a udta box that must grow moves moov to the end, leaving the frames where they are', async () => {
  const xmp = encodeBox('XMP_', Buffer.from(RATED_PACKET));
  const before = quickTimeFile({ udta: [xmp] });
  const file = await fileOf('grow.m4v', before);
  await writeFileTags(file, { rating: 1 });
  const after = await bytesOf(file);
  expect(topTypes(after)).toEqual(['ftyp', 'free', 'mdat', 'moov']);
  expect(keepsFrames(before, after)).toBe(true);
  expect(changedBytes(before, after)).toBe(4);
  expect((await readFileTags(file)).rating).toBe(1);
});

test('a file with no XMP gains a uuid box at its end', async () => {
  const xtra = encodeBox('Xtra', encodeXtra(withNumber([], SHARED_USER_RATING, 1)));
  const before = quickTimeFile({ udta: [xtra] });
  const file = await fileOf('plain.mp4', before);
  await writeFileTags(file, { rating: 2 });
  const after = await bytesOf(file);
  expect(topTypes(after)).toEqual(['ftyp', 'moov', 'mdat', 'uuid']);
  expect(changedBytes(before, after)).toBeLessThanOrEqual(8);
  expect((await readFileTags(file)).rating).toBe(2);
});

test('XMP with too little room is written anew at the end, and the old box freed', async () => {
  const xtra = encodeBox('Xtra', encodeXtra(withNumber([], SHARED_USER_RATING, 25)));
  const uuid = encodeBox(
    'uuid',
    Buffer.from(RATED_PACKET.replace('<xmp:Rating>2</xmp:Rating>', '')),
    XMP_UUID,
  );
  const before = quickTimeFile({ top: [uuid, encodeBox('mdat', FRAMES)], udta: [xtra] });
  const file = await fileOf('tight.mp4', before);
  await writeFileTags(file, { rating: 4 });
  const after = await bytesOf(file);
  expect(topTypes(after)).toEqual(['ftyp', 'moov', 'free', 'mdat', 'uuid']);
  expect(keepsFrames(before, after)).toBe(true);
  expect((await readFileTags(file)).rating).toBe(4);
});

test('frames with a 64-bit size are kept as they are', async () => {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(1, 0);
  header.write('mdat', 4, 'latin1');
  header.writeBigUInt64BE(BigInt(16 + FRAMES.length), 8);
  const before = quickTimeFile({ top: [header, FRAMES] });
  const file = await fileOf('long.mp4', before);
  await writeFileTags(file, { rating: 3 });
  const after = await bytesOf(file);
  expect(keepsFrames(before, after)).toBe(true);
  expect((await readFileTags(file)).rating).toBe(3);
});

test('frames that run to the end of the file leave nowhere to add a box, so nothing changes', async () => {
  const toEnd = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from('mdat'), FRAMES]);
  const before = quickTimeFile({ top: [toEnd] });
  const file = await fileOf('open-ended.mp4', before);
  expect((await readFileTags(file)).rating).toBeUndefined();
  await expect(writeFileTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
});

test('a malformed file is refused, and left as it was', async () => {
  const before = quickTimeFile({});
  before.writeUInt32BE(1_000_000, before.indexOf('mdat') - 4);
  const file = await fileOf('broken.mp4', before);
  await expect(readFileTags(file)).rejects.toThrow(TagsError);
  await expect(writeFileTags(file, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(file)).toEqual(before);
  const noMoov = await fileOf('no-moov.mp4', encodeBox('mdat', FRAMES));
  await expect(writeFileTags(noMoov, { rating: 3 })).rejects.toThrow(TagsError);
  // A download that failed can leave a web page saved under a video's name.
  const page = Buffer.from('<!doctype html><html lang=en><head><title>Not found</title></head>');
  const webPage = await fileOf('page.mp4', page);
  await expect(writeFileTags(webPage, { rating: 3 })).rejects.toThrow(TagsError);
  expect(await bytesOf(webPage)).toEqual(page);
});

test('a site’s rating is marked, and the person’s rating takes the mark out', async () => {
  const file = await copyOfFixture('clip.mp4');
  await writeFileTags(file, { rating: 3, source: 'site' });
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: true, rating: 3 });
  expect(readValue((await tagsOf(file)).packet ?? '', RATING_PERCENT)).toBe('50');
  await writeFileTags(file, { rating: 3 });
  const { packet } = await tagsOf(file);
  expect(readValue(packet ?? '', RATING_PERCENT)).toBeUndefined();
  expect(readValue(packet ?? '', RATING)).toBe('3');
  await expect(readFileTags(file)).resolves.toMatchObject({ isRatedBySite: false, rating: 3 });
});

test('keywords are read from dc:subject and the categories, and the categories written', async () => {
  const packet = RATED_PACKET.replace(
    '</rdf:Description>',
    "<dc:subject xmlns:dc='http://purl.org/dc/elements/1.1/'><rdf:Bag><rdf:li>Beach</rdf:li></rdf:Bag></dc:subject></rdf:Description>",
  );
  const xtra = encodeBox(
    'Xtra',
    encodeXtra(withStrings([], CATEGORY, ['sea', 'beach', 'Summer holidays'])),
  );
  const before = quickTimeFile({
    top: [encodeBox('mdat', FRAMES), encodeBox('uuid', Buffer.from(packet), XMP_UUID)],
    udta: [xtra],
  });
  const file = await fileOf('tagged.mp4', before);
  await expect(readFileTags(file)).resolves.toMatchObject({
    keywords: ['Beach', 'sea', 'Summer holidays'],
  });
  // Fewer categories fit where the old ones were, with a `free` box after them.
  await writeFileTags(file, { keywords: ['sea'] });
  expect((await bytesOf(file)).length).toBe(before.length);
  await expect(readFileTags(file)).resolves.toMatchObject({ keywords: ['Beach', 'sea'] });
});

test('a packet kept at its length decodes as the same packet', () => {
  const bytes = encodePacket(RATED_PACKET, Buffer.byteLength(RATED_PACKET) + 10);
  expect(bytes?.toString().trim()).toBe(RATED_PACKET);
});
