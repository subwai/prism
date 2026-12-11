import {
  encodeElement,
  encodeSize,
  encodeUnsigned,
  encodeVoid,
  fillSpace,
  parseElements,
  readUnsigned,
  VOID_ID,
} from '#matroska/ebml';
import { TagsError } from '#tags-error';
import { expect, test } from 'vitest';

test('elements are read back as they are written, with IDs of every length', () => {
  const bytes = Buffer.concat([
    encodeElement(0xec, Buffer.alloc(3)),
    encodeElement(0x4d_bb, Buffer.alloc(200)),
    encodeElement(0x1a_45_df_a3, Buffer.alloc(1)),
  ]);
  expect(parseElements(bytes).map(({ id, dataStart, end }) => [id, dataStart, end])).toEqual([
    [0xec, 2, 5],
    [0x4d_bb, 9, 209],
    [0x1a_45_df_a3, 214, 215],
  ]);
});

test('a size can take more bytes than it needs, and all ones means unknown', () => {
  expect(encodeSize(5, 1)).toEqual(Buffer.from([0x85]));
  expect(encodeSize(5, 2)).toEqual(Buffer.from([0x40, 0x05]));
  expect(encodeSize(127, 1)).toBeNull();
  const unknown = Buffer.from([
    0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ]);
  const segment = Buffer.concat([unknown, Buffer.alloc(4)]);
  expect(parseElements(segment)[0]).toMatchObject({
    end: 16,
    hasUnknownSize: true,
  });
});

test('unsigned integers are written in the fewest bytes', () => {
  expect(encodeUnsigned(0)).toEqual(Buffer.from([0]));
  expect(encodeUnsigned(57_348)).toEqual(Buffer.from([0xe0, 0x04]));
  expect(readUnsigned(encodeUnsigned(2 ** 40 + 3))).toBe(2 ** 40 + 3);
});

test('an element fills a space with a Void after it, taking a longer size for a gap of one', () => {
  // Tags' 4-byte ID, a 1-byte size and 5 bytes of data take 10 bytes.
  const data = Buffer.alloc(5);
  for (const length of [10, 11, 12, 40, 300]) {
    // Written over a space of zeros, as the Void's data is whatever was there.
    const space = Buffer.alloc(length);
    fillSpace(0x12_54_c3_67, data, length)?.copy(space);
    const elements = parseElements(space);
    expect(elements.at(-1)?.end).toBe(length);
    expect(elements[0]?.end).toBeLessThanOrEqual(length);
    expect(elements.slice(1).every(({ id }) => id === VOID_ID)).toBe(true);
  }
  expect(fillSpace(0x12_54_c3_67, data, 9)).toBeNull();
  expect(parseElements(encodeVoid(1000))).toHaveLength(1);
});

test('an element whose size runs past its parent is refused', () => {
  const element = encodeElement(0xec, Buffer.alloc(3));
  expect(() => parseElements(element.subarray(0, 4))).toThrow(TagsError);
  expect(() => parseElements(Buffer.from([0x00, 0x81]))).toThrow(TagsError);
});
