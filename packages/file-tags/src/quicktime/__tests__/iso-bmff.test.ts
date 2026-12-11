import { encodeBox, encodeFreeBox, parseBoxes, readBoxes } from '#quicktime/iso-bmff';
import { TagsError } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { fileOf } from '../../__tests__/files.ts';
import { open } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('boxes are listed by their headers, with a uuid box’s own type', () => {
  const uuid = 'BE7ACFCB97A942E89C71999491E3AFAC';
  const bytes = Buffer.concat([
    encodeBox('ftyp', Buffer.from('isom')),
    encodeBox('uuid', Buffer.from('<x/>'), uuid),
    encodeFreeBox(10),
  ]);
  expect(
    parseBoxes(bytes).map(({ type, start, contentStart, end, userType }) => [
      type,
      start,
      contentStart,
      end,
      userType,
    ]),
  ).toEqual([
    ['ftyp', 0, 8, 12, undefined],
    ['uuid', 12, 36, 40, uuid],
    ['free', 40, 48, 50, undefined],
  ]);
});

test('a 64-bit size and a size running to the end are read', () => {
  const long = Buffer.alloc(24);
  long.writeUInt32BE(1, 0);
  long.write('mdat', 4, 'latin1');
  long.writeBigUInt64BE(24n, 8);
  const toEnd = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from('mdat'), Buffer.alloc(20)]);
  expect(parseBoxes(long)[0]).toMatchObject({ contentStart: 16, end: 24, runsToEnd: false });
  expect(parseBoxes(toEnd)[0]).toMatchObject({ contentStart: 8, end: 28, runsToEnd: true });
});

test('a box that doesn’t fit what holds it is refused', () => {
  const tooLong = encodeBox('moov', Buffer.alloc(8));
  tooLong.writeUInt32BE(100, 0);
  const tooShort = encodeBox('moov', Buffer.alloc(8));
  tooShort.writeUInt32BE(4, 0);
  expect(() => parseBoxes(tooLong)).toThrow(TagsError);
  expect(() => parseBoxes(tooShort)).toThrow(TagsError);
});

test('a few padding bytes at the end of a list are not a box', () => {
  const bytes = Buffer.concat([encodeBox('Xtra', Buffer.alloc(4)), Buffer.alloc(4)]);
  expect(parseBoxes(bytes)).toHaveLength(1);
});

test('a file’s boxes are read from their headers alone', async () => {
  const ftyp = encodeBox('ftyp', Buffer.alloc(8));
  const mdat = encodeBox('mdat', Buffer.alloc(200_000));
  const file = await fileOf('boxes.mp4', Buffer.concat([ftyp, mdat]));
  const handle = await open(file, 'r');
  try {
    const boxes = await readBoxes(new WindowedFile(handle, 200_024), { end: 200_024, start: 0 });
    expect(boxes.map(({ type, end }) => [type, end])).toEqual([
      ['ftyp', 16],
      ['mdat', 200_024],
    ]);
  } finally {
    await handle.close();
  }
});
