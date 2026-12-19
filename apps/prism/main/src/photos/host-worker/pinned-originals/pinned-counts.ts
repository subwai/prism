import type { LocalItem } from '#photos/host-worker/pinned-originals/folder-plan';
import type { PinnedCounts } from '@prism/shared';

// Sums of what the pinned folders hold and what this Mac holds of it, as the activity panel shows.

export const NO_COUNTS: PinnedCounts = {
  heldBytes: 0,
  heldFiles: 0,
  wantedBytes: 0,
  wantedFiles: 0,
};

/** Whether this Mac holds every file the counts say the folders hold. */
export function isFullyHeld(counts: PinnedCounts): boolean {
  return counts.heldFiles >= counts.wantedFiles;
}

export function isSameCounts(first: PinnedCounts, second: PinnedCounts): boolean {
  return (
    first.heldBytes === second.heldBytes &&
    first.heldFiles === second.heldFiles &&
    first.wantedBytes === second.wantedBytes &&
    first.wantedFiles === second.wantedFiles
  );
}

export function sumOfCounts(first: PinnedCounts, second: PinnedCounts): PinnedCounts {
  return {
    heldBytes: first.heldBytes + second.heldBytes,
    heldFiles: first.heldFiles + second.heldFiles,
    wantedBytes: first.wantedBytes + second.wantedBytes,
    wantedFiles: first.wantedFiles + second.wantedFiles,
  };
}

/** How `after` differs from `before`, to add to a total that counted `before`. */
export function changeOfCounts(after: PinnedCounts, before: PinnedCounts): PinnedCounts {
  return {
    heldBytes: after.heldBytes - before.heldBytes,
    heldFiles: after.heldFiles - before.heldFiles,
    wantedBytes: after.wantedBytes - before.wantedBytes,
    wantedFiles: after.wantedFiles - before.wantedFiles,
  };
}

/** One more file of `size` bytes, wanted and held, such as an added file kept as its copy. */
export function countsOfOneCopy(size: number): PinnedCounts {
  return { heldBytes: size, heldFiles: 1, wantedBytes: size, wantedFiles: 1 };
}

/** A file of `size` bytes, already counted as wanted, now held as it has downloaded. */
export function countsOfOneDownload(size: number): PinnedCounts {
  return { heldBytes: size, heldFiles: 1, wantedBytes: 0, wantedFiles: 0 };
}

/** The copies in a folder, counted as what it held when every copy was up to date. */
export function countsOfCopies(local: readonly LocalItem[]): PinnedCounts {
  const files = local.filter((item) => item.kind === 'file');
  const bytes = files.reduce((sum, item) => sum + item.size, 0);
  return {
    heldBytes: bytes,
    heldFiles: files.length,
    wantedBytes: bytes,
    wantedFiles: files.length,
  };
}
