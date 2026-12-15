import { isRewrittenWholeInPlace, SETTLED_FOR_MS } from '#notes/writing/whole-rewrite';
import { expect, test } from 'vitest';

const NOW = 1_800_000_000_000;
const SETTLED = { fileId: '42', modifiedMs: NOW - SETTLED_FOR_MS, sizeBytes: 1000 };

function isRewritten(before: typeof SETTLED, after: Partial<typeof SETTLED>): boolean {
  return isRewrittenWholeInPlace({ after: { ...before, ...after }, before, seenAtMs: NOW });
}

test('a settled photo that kept its file ID but changed its length was rewritten whole in place', () => {
  expect(isRewritten(SETTLED, { modifiedMs: NOW, sizeBytes: 1200 })).toBe(true);
  // Today's in-place rating keeps the length; a swap gives the file a new ID.
  expect(isRewritten(SETTLED, { modifiedMs: NOW })).toBe(false);
  expect(isRewritten(SETTLED, { fileId: '43', sizeBytes: 1200 })).toBe(false);
});

test('a photo still arriving, or one the catalog first saw partway, doesn’t count', () => {
  const arriving = { ...SETTLED, modifiedMs: NOW - 2000 };
  expect(isRewritten(arriving, { modifiedMs: NOW, sizeBytes: 6000 })).toBe(false);
  // A copy that ends by giving the file its source's old time.
  expect(
    isRewritten(arriving, { modifiedMs: NOW - 400 * 24 * 60 * 60 * 1000, sizeBytes: 6000 }),
  ).toBe(false);
});

test('what the listing doesn’t say counts as no', () => {
  const unknown = { fileId: null, modifiedMs: null, sizeBytes: null };
  expect(isRewrittenWholeInPlace({ after: SETTLED, before: unknown, seenAtMs: NOW })).toBe(false);
  expect(isRewrittenWholeInPlace({ after: unknown, before: SETTLED, seenAtMs: NOW })).toBe(false);
});
