import { affectedBlockIndexes, normalizePatchSpans } from '#operations/patch-ranges';
import { BLOCK_SIZE_BYTES, MAX_PATCH_RANGES } from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('patch range normalization', () => {
  it('sorts, clips, and merges overlapping or adjacent ranges', () => {
    expect(
      normalizePatchSpans({
        ranges: [
          { length: 20, offset: 50 },
          { length: 15, offset: 10 },
          { length: 10, offset: 25 },
          { length: 10, offset: 60 },
          { length: 50, offset: 90 },
        ],
        sizeAfterBytes: 100,
        sizeBeforeBytes: 100,
      }),
    ).toEqual([
      { length: 25, offset: 10 },
      { length: 20, offset: 50 },
      { length: 10, offset: 90 },
    ]);
  });

  it('splits ranges longer than one 4 MiB block', () => {
    const length = BLOCK_SIZE_BYTES + 123;
    expect(
      normalizePatchSpans({
        ranges: [{ length, offset: 10 }],
        sizeAfterBytes: length + 100,
        sizeBeforeBytes: length + 100,
      }),
    ).toEqual([
      { length: BLOCK_SIZE_BYTES, offset: 10 },
      { length: 123, offset: 10 + BLOCK_SIZE_BYTES },
    ]);
  });

  it('returns null if growth past sizeBeforeBytes is not fully covered', () => {
    expect(
      normalizePatchSpans({
        ranges: [{ length: 10, offset: 105 }],
        sizeAfterBytes: 115,
        sizeBeforeBytes: 100,
      }),
    ).toBeNull();
    expect(
      normalizePatchSpans({
        ranges: [{ length: 15, offset: 100 }],
        sizeAfterBytes: 115,
        sizeBeforeBytes: 100,
      }),
    ).toEqual([{ length: 15, offset: 100 }]);
  });

  it('returns null when a patch exceeds MAX_PATCH_RANGES slices', () => {
    const tooLarge = (MAX_PATCH_RANGES + 1) * BLOCK_SIZE_BYTES;
    expect(
      normalizePatchSpans({
        ranges: [{ length: tooLarge, offset: 0 }],
        sizeAfterBytes: tooLarge,
        sizeBeforeBytes: tooLarge,
      }),
    ).toBeNull();
  });
});

describe('affected block indexes', () => {
  it('names every 4 MiB block overlapped by spans', () => {
    expect(
      affectedBlockIndexes({
        sizeAfterBytes: 20 * 1024 * 1024,
        sizeBeforeBytes: 20 * 1024 * 1024,
        spans: [
          { length: 100, offset: 10 },
          { length: 200, offset: BLOCK_SIZE_BYTES * 2 - 50 },
        ],
      }),
    ).toEqual([0, 1, 2]);
  });

  it('includes a shortened final block when shrinking mid-block, but not on an exact boundary', () => {
    expect(
      affectedBlockIndexes({
        sizeAfterBytes: BLOCK_SIZE_BYTES * 2 + 50,
        sizeBeforeBytes: BLOCK_SIZE_BYTES * 3,
        spans: [],
      }),
    ).toEqual([2]);

    expect(
      affectedBlockIndexes({
        sizeAfterBytes: BLOCK_SIZE_BYTES * 2,
        sizeBeforeBytes: BLOCK_SIZE_BYTES * 3,
        spans: [],
      }),
    ).toEqual([]);
  });
});
