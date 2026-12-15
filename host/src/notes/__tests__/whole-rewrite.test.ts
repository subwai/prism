import { isRewrittenWholeInPlace } from '#notes/writing/whole-rewrite';
import { expect, test } from 'vitest';

test('a photo that kept its file ID but changed its length was rewritten whole in place', () => {
  const before = { fileId: '42', sizeBytes: 1000 };
  expect(isRewrittenWholeInPlace(before, { fileId: '42', sizeBytes: 1200 })).toBe(true);
  // Today's in-place rating keeps the length; a swap gives the file a new ID.
  expect(isRewrittenWholeInPlace(before, { fileId: '42', sizeBytes: 1000 })).toBe(false);
  expect(isRewrittenWholeInPlace(before, { fileId: '43', sizeBytes: 1200 })).toBe(false);
  // A file the catalog didn't list before, or no longer lists, says nothing.
  expect(isRewrittenWholeInPlace({ fileId: null, sizeBytes: null }, before)).toBe(false);
  expect(isRewrittenWholeInPlace(before, { fileId: null, sizeBytes: null })).toBe(false);
});
