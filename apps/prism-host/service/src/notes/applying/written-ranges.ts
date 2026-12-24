import { type ByteSlice, MAX_CHANGED_RANGES, rangesFitSizes } from '@prism/sync';

/**
 * The ranges an edit wrote, as a log entry lists them: in file order, with those that touch made one.
 * Returns `null`, for a mirror to copy the whole file, if they don't say how the file got its new
 * size, or are too many.
 */
export function mergeWrittenRanges(
  written: readonly ByteSlice[],
  sizes: { afterBytes: number; beforeBytes: number },
): ByteSlice[] | null {
  const merged: ByteSlice[] = [];
  for (const range of written.toSorted((left, right) => left.offset - right.offset)) {
    // An edit may write past where it then cuts the file off.
    const end = Math.min(sizes.afterBytes, range.offset + range.length);
    const previous = merged.at(-1);
    if (previous && range.offset <= previous.offset + previous.length) {
      previous.length = Math.max(previous.length, end - previous.offset);
    } else if (end > range.offset) {
      merged.push({ length: end - range.offset, offset: range.offset });
    }
  }
  const isUsable = merged.length <= MAX_CHANGED_RANGES && rangesFitSizes(merged, sizes);
  return isUsable ? merged : null;
}
