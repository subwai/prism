import { type LastPrismWrite, matchNoteToFile, MODIFIED_TIME_TOLERANCE_MS } from '#merge';
import type { FileIdentity } from '#notes';
import { describe, expect, it } from 'vitest';

const NOON = Date.UTC(2026, 11, 10, 12);

describe('matchNoteToFile', () => {
  const saw = seenFile();
  const prismWrite: LastPrismWrite = {
    modifiedTimeMs: NOON + 60_000,
    opId: 'a'.repeat(32),
    sizeBytes: saw.sizeBytes,
  };
  const asSeen = {
    contentFingerprint: null,
    modifiedTimeMs: saw.modifiedTimeMs,
    sizeBytes: saw.sizeBytes,
  };
  const asPrismLeftIt = { ...asSeen, modifiedTimeMs: prismWrite.modifiedTimeMs };

  it.each([
    { current: null, expected: 'missing', lastPrismWrite: null, name: 'no file at the path' },
    { current: asSeen, expected: 'matches', lastPrismWrite: null, name: 'the file as seen' },
    {
      current: { ...asSeen, modifiedTimeMs: saw.modifiedTimeMs + MODIFIED_TIME_TOLERANCE_MS },
      expected: 'matches',
      lastPrismWrite: null,
      name: 'a modified time within the tolerance',
    },
    {
      current: { ...asSeen, modifiedTimeMs: saw.modifiedTimeMs + MODIFIED_TIME_TOLERANCE_MS + 1 },
      expected: 'changed-outside',
      lastPrismWrite: null,
      name: 'a modified time past the tolerance',
    },
    {
      current: { ...asSeen, sizeBytes: saw.sizeBytes + 1 },
      expected: 'changed-outside',
      lastPrismWrite: null,
      name: 'another size',
    },
    {
      current: { ...asSeen, contentFingerprint: 'sha256:ffffffffffffffffffffffffffffffff' },
      expected: 'changed-outside',
      lastPrismWrite: null,
      name: 'another content fingerprint',
    },
    {
      current: asPrismLeftIt,
      expected: 'changed-by-prism',
      lastPrismWrite: prismWrite,
      name: "a file another device's note changed since",
    },
    {
      current: asPrismLeftIt,
      expected: 'changed-outside',
      lastPrismWrite: null,
      name: 'the same change with no Prism note behind it',
    },
  ])('$name: $expected', ({ current, expected, lastPrismWrite }) => {
    expect(matchNoteToFile({ current, lastPrismWrite, saw })).toEqual({ kind: expected });
  });

  it("matches a file as the same device's previous note left it", () => {
    const afterOwn = { ...saw, afterOwnNote: prismWrite.opId };

    expect(
      matchNoteToFile({ current: asPrismLeftIt, lastPrismWrite: prismWrite, saw: afterOwn }),
    ).toEqual({ kind: 'matches' });
  });
});

function seenFile(): FileIdentity {
  return {
    afterOwnNote: null,
    contentFingerprint: 'sha256:00112233445566778899aabbccddeeff',
    fileIdHint: null,
    modifiedTimeMs: NOON,
    path: '2019/Beach/IMG_0412.jpg',
    sizeBytes: 4_812_334,
  };
}
