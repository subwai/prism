import {
  CATEGORY,
  encodeXtra,
  parseXtra,
  readNumber,
  readStrings,
  SHARED_USER_RATING,
  withNumber,
  withStrings,
} from '#quicktime/xtra-box';
import { TagsError } from '#tags-error';
import { expect, test } from 'vitest';

test('a rating and categories are written and read back, and taken out', () => {
  let entries = withNumber([], SHARED_USER_RATING, 75);
  entries = withStrings(entries, CATEGORY, ['beach', 'summer']);
  const parsed = parseXtra(encodeXtra(entries));
  expect(readNumber(parsed, SHARED_USER_RATING)).toBe(75);
  expect(readStrings(parsed, CATEGORY)).toEqual(['beach', 'summer']);
  const emptied = withStrings(withNumber(parsed, SHARED_USER_RATING, null), CATEGORY, []);
  expect(emptied).toEqual([]);
});

test('an entry is laid out as Windows writes it', () => {
  const [entry] = withNumber([], SHARED_USER_RATING, 99);
  // Size, name length, name, count, then the value's size, its type and the number.
  const expected = Buffer.alloc(12 + 19 + 6 + 8);
  expected.writeUInt32BE(expected.length, 0);
  expected.writeUInt32BE(19, 4);
  expected.write(SHARED_USER_RATING, 8, 'latin1');
  expected.writeUInt32BE(1, 27);
  expected.writeUInt32BE(14, 31);
  expected.writeUInt16BE(19, 35);
  expected.writeBigUInt64LE(99n, 37);
  expect(entry?.bytes).toEqual(expected);
});

test('entries it doesn’t know are kept as they are', () => {
  const other = withStrings([], 'WM/Publisher', ['someone']);
  const edited = withNumber(parseXtra(encodeXtra(other)), SHARED_USER_RATING, 1);
  expect(readStrings(edited, 'WM/Publisher')).toEqual(['someone']);
});

test('an Xtra box that doesn’t add up is refused', () => {
  const content = encodeXtra(withNumber([], SHARED_USER_RATING, 1));
  content.writeUInt32BE(1000, 0);
  expect(() => parseXtra(content)).toThrow(TagsError);
});
