import type { ChangedByteRange } from '#operations/pending-change';
import { BLOCK_SIZE_BYTES, countBlocks, MAX_PATCH_RANGES } from '@prism/sync';

/**
 * Turns raw byte ranges reported by a file edit into sorted, non-overlapping slices of at most
 * `BLOCK_SIZE_BYTES` each, ready to hash into a `FilePatch`. Returns `null` if the ranges don't
 * cover all new bytes past `sizeBeforeBytes`, or if the patch would need more than
 * `MAX_PATCH_RANGES` slices (the caller then falls back to sending the whole file).
 */
export function normalizePatchSpans(options: {
  ranges: readonly ChangedByteRange[];
  sizeAfterBytes: number;
  sizeBeforeBytes: number;
}): ChangedByteRange[] | null {
  const { ranges, sizeAfterBytes, sizeBeforeBytes } = options;
  const clipped = ranges
    .map(({ length, offset }) => {
      const start = Math.max(0, offset);
      const end = Math.min(sizeAfterBytes, offset + length);
      return { length: end - start, offset: start };
    })
    .filter((range) => range.length > 0)
    .toSorted((left, right) => left.offset - right.offset);

  const merged: ChangedByteRange[] = [];
  for (const range of clipped) {
    const previous = merged.at(-1);
    if (previous && range.offset <= previous.offset + previous.length) {
      const end = Math.max(previous.offset + previous.length, range.offset + range.length);
      previous.length = end - previous.offset;
    } else {
      merged.push({ ...range });
    }
  }

  // Every byte past the old length must be covered, since a mirror has no old bytes there.
  let tailCovered = sizeBeforeBytes;
  for (const range of merged) {
    const end = range.offset + range.length;
    if (end > tailCovered) {
      if (range.offset > tailCovered) {
        return null;
      }
      tailCovered = end;
    }
  }
  if (tailCovered < sizeAfterBytes) {
    return null;
  }

  const slices: ChangedByteRange[] = [];
  for (const range of merged) {
    let { length: remaining, offset } = range;
    while (remaining > 0) {
      const length = Math.min(BLOCK_SIZE_BYTES, remaining);
      slices.push({ length, offset });
      offset += length;
      remaining -= length;
      if (slices.length > MAX_PATCH_RANGES) {
        return null;
      }
    }
  }
  return slices;
}

/**
 * Returns the sorted block indexes whose hashes in a `BlockHashTable` may differ after
 * writing `spans` and changing size from `sizeBeforeBytes` to `sizeAfterBytes`.
 */
export function affectedBlockIndexes(options: {
  blockSizeBytes?: number;
  sizeAfterBytes: number;
  sizeBeforeBytes: number;
  spans: readonly ChangedByteRange[];
}): number[] {
  const { blockSizeBytes = BLOCK_SIZE_BYTES, sizeAfterBytes, sizeBeforeBytes, spans } = options;
  const totalAfter =
    blockSizeBytes === BLOCK_SIZE_BYTES
      ? countBlocks(sizeAfterBytes)
      : Math.ceil(sizeAfterBytes / blockSizeBytes);
  const indexes = new Set<number>();
  for (const span of spans) {
    const first = Math.floor(span.offset / blockSizeBytes);
    const last = Math.floor((span.offset + span.length - 1) / blockSizeBytes);
    for (let index = first; index <= last && index < totalAfter; index += 1) {
      indexes.add(index);
    }
  }
  // If the file shrank inside a block, the new final block is shorter so its hash changed.
  if (sizeAfterBytes < sizeBeforeBytes && sizeAfterBytes % blockSizeBytes !== 0) {
    indexes.add(totalAfter - 1);
  }
  return [...indexes].toSorted((left, right) => left - right);
}
