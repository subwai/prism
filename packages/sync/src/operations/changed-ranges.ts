import { NonNegativeInt, PositiveInt } from '#protocol/primitives';
import { array, type InferOutput, maxLength, pipe, strictObject } from 'valibot';

// The bytes Prism's own edit of a file wrote, such as a rating. A mirror that has the file as it was
// before the edit asks the primary for only these bytes, so rating a 4 GB video sends a few KB.

/** The most ranges one change names. Prism's own edits write a handful; past this a file is sent whole. */
export const MAX_CHANGED_RANGES = 4096;

/** A run of a file's bytes: where it starts, and how many bytes it covers. */
export const ByteSliceSchema = strictObject({
  length: PositiveInt,
  offset: NonNegativeInt,
});
export type ByteSlice = InferOutput<typeof ByteSliceSchema>;

export const ChangedRangesSchema = pipe(array(ByteSliceSchema), maxLength(MAX_CHANGED_RANGES));

/**
 * Whether writing `ranges` turns the file from its size before into its size after: they are in file
 * order, don't overlap, end within the new size, and leave no hole past the old end, where a mirror
 * has no bytes of its own.
 */
export function rangesFitSizes(
  ranges: readonly ByteSlice[],
  sizes: { afterBytes: number; beforeBytes: number },
): boolean {
  let end = 0;
  for (const { length, offset } of ranges) {
    if (offset < end || offset > Math.max(end, sizes.beforeBytes)) {
      return false;
    }
    end = offset + length;
  }
  return end <= sizes.afterBytes && Math.max(end, sizes.beforeBytes) >= sizes.afterBytes;
}
