// A file patch: how to turn a mirror's copy of a file into the primary's new version by writing
// only some byte ranges, rather than fetching the whole file again. Prism's own edits, such as a
// rating, name the exact bytes they wrote; a change made outside Prism to a file over 16 MiB is
// found by comparing block-hash tables and sent as the changed 4 MiB blocks.
//
// A patch travels in two parts. The description below sits inside the operation-log entry that
// changed the file, so it is covered by the log's hash chain. The new bytes follow separately,
// as one stream: each range's bytes in the order the ranges are listed, with nothing between.

import { findChangedBlocks } from '#blocks/block-diff';
import { BLOCK_SIZE_BYTES, blockHashAt, type BlockHashTable } from '#blocks/block-hash-table';
import { NonNegativeInt, PositiveInt } from '#protocol/primitives';
import {
  array,
  check,
  type InferOutput,
  maxLength,
  maxValue,
  pipe,
  regex,
  strictObject,
  string,
} from 'valibot';

/**
 * The most ranges one patch may hold: 16 GiB of changed 4 MiB blocks. A file with more changed
 * blocks is sent whole, which costs about the same, and the cap keeps one log entry under about
 * half a megabyte.
 */
export const MAX_PATCH_RANGES = 4096;

/** A plain SHA-256 as `sha256:<64 hex digits>`. */
const Sha256Schema = pipe(
  string(),
  regex(/^sha256:[0-9a-f]{64}$/u, 'Hash must look like "sha256:<64 hex digits>".'),
);

const RangeLengthSchema = pipe(PositiveInt, maxValue(BLOCK_SIZE_BYTES));

/**
 * One run of new bytes. A range is at most one block long, so a mirror can hold a range in memory
 * and check its hash before writing any of it.
 */
const PatchRangeSchema = strictObject({
  /** `sha256:<hex>` of the range's new bytes. */
  hash: Sha256Schema,
  length: RangeLengthSchema,
  /** Where the range starts in the new file. */
  offset: NonNegativeInt,
});
export type PatchRange = InferOutput<typeof PatchRangeSchema>;

/** The ranges of a patch, at most `MAX_PATCH_RANGES` of them. */
const PatchRangesSchema = pipe(array(PatchRangeSchema), maxLength(MAX_PATCH_RANGES));

function hasValidRanges(patch: {
  ranges: PatchRange[];
  sizeAfterBytes: number;
  sizeBeforeBytes: number;
}): boolean {
  return checkPatchRanges(patch) === null;
}

/** A file patch's description; see the top of this module. */
export const FilePatchSchema = pipe(
  strictObject({
    /** The ranges to write, in file order, never overlapping. */
    ranges: PatchRangesSchema,
    /** The file's length after the patch: a mirror cuts it short or the ranges extend it. */
    sizeAfterBytes: NonNegativeInt,
    /** The file's length the patch applies to. */
    sizeBeforeBytes: NonNegativeInt,
  }),
  check(hasValidRanges, 'A patch must have ordered, in-bounds ranges.'),
);
export type FilePatch = InferOutput<typeof FilePatchSchema>;

/**
 * Returns why a patch's ranges can't be applied, or `null` if they can: they must be in file
 * order without overlapping, end within the new size, and cover every byte the file grows by.
 */
export function checkPatchRanges(patch: {
  ranges: readonly PatchRange[];
  sizeAfterBytes: number;
  sizeBeforeBytes: number;
}): string | null {
  let previousEnd = 0;
  // The new tail must be covered with no holes, since a mirror has no old bytes there.
  let tailCoveredUpTo = patch.sizeBeforeBytes;
  for (const range of patch.ranges) {
    const end = range.offset + range.length;
    if (range.offset < previousEnd) {
      return 'Ranges overlap or are out of order.';
    }
    if (end > patch.sizeAfterBytes) {
      return 'A range ends past the new size.';
    }
    if (end > tailCoveredUpTo) {
      if (range.offset > tailCoveredUpTo) {
        return 'The bytes the file grows by are not all covered.';
      }
      tailCoveredUpTo = end;
    }
    previousEnd = end;
  }
  if (tailCoveredUpTo < patch.sizeAfterBytes) {
    return 'The bytes the file grows by are not all covered.';
  }
  return null;
}

/** How many bytes follow a patch's description: the sum of its ranges' lengths. */
export function measurePatchBody(patch: FilePatch): number {
  return patch.ranges.reduce((total, range) => total + range.length, 0);
}

export type BlockPatchPlan =
  | { kind: 'patch'; patch: FilePatch }
  /** More blocks changed than one patch may hold: send the whole file. */
  | { kind: 'whole-file' };

/**
 * Plans the patch for a change found by comparing a file's block-hash tables from before and
 * after: one range for each changed block, whose hash is that block's hash.
 */
export function planBlockPatch(options: {
  after: BlockHashTable;
  before: BlockHashTable;
}): BlockPatchPlan {
  const changedBlocks = findChangedBlocks(options);
  if (changedBlocks.length > MAX_PATCH_RANGES) {
    return { kind: 'whole-file' };
  }
  const sizeAfterBytes = options.after.fileSizeBytes;
  const ranges = changedBlocks.map((index) => {
    const offset = index * BLOCK_SIZE_BYTES;
    const hash = Buffer.from(blockHashAt(options.after, index)).toString('hex');
    return {
      hash: `sha256:${hash}`,
      length: Math.min(BLOCK_SIZE_BYTES, sizeAfterBytes - offset),
      offset,
    };
  });
  return {
    kind: 'patch',
    patch: { ranges, sizeAfterBytes, sizeBeforeBytes: options.before.fileSizeBytes },
  };
}
