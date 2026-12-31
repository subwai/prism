import { requireWritten, withRatingFailure } from '#disk/rating-file';
import type { SafeWriter } from '#disk/safe-write/safe-writer';
import { type ListedSidecar, lookAtSidecar } from '#disk/sidecar-file';
import type { Rating } from '@prism/shared';
import { isNameTaken } from '@prism/shared/fs-errors';
import { withSidecarRating } from '@prism/xmp-adjustments';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** A sidecar as a rating left it. */
export interface SidecarRewrite {
  /** The sidecar before, or `null` if the rating made it. */
  before: ListedSidecar | null;
  /** The sidecar now, the same as before if it had the rating already. */
  after: ListedSidecar;
  /** What it says now. */
  xmpText: string;
}

/** Which sidecar to write a rating into. */
interface RatingInSidecar {
  /** The sidecar's full path, whether or not it is there yet. */
  file: string;
  /** The rating, or `null` to take it away. */
  stars: Rating | null;
  writer: SafeWriter;
}

/**
 * Writes `stars` into the sidecar at `file`, changing nothing else in it, or makes a sidecar that
 * holds only the rating. Returns `null` if there is no sidecar and no rating to keep in one.
 */
export function writeRatingIntoSidecar(rating: RatingInSidecar): Promise<SidecarRewrite | null> {
  return withRatingFailure(async () => {
    const directory = path.dirname(rating.file);
    const name = path.basename(rating.file);
    const before = await lookAtSidecar(directory, name);
    if (!before && rating.stars === null) {
      return null;
    }
    const bytes = await (before ? rewriteSidecar(rating, before) : addSidecar(rating));
    const after = await lookAtSidecar(directory, name);
    if (!after) {
      throw new Error('Another app took its sidecar away. Try again.');
    }
    return { after, before, xmpText: bytes.toString('utf8') };
  });
}

/** Rates the sidecar `before` describes, swapping in a new copy, and returns what it holds. */
async function rewriteSidecar(
  { file, stars, writer }: RatingInSidecar,
  before: ListedSidecar,
): Promise<Buffer> {
  const oldBytes = await readFile(file);
  const newBytes = withSidecarRating(oldBytes, stars);
  if (newBytes.equals(oldBytes)) {
    return oldBytes;
  }
  requireWritten(
    await writer.swapInNewFile({
      expected: { mtimeMs: before.modifiedMs, size: before.size },
      file,
      writeNewFile: (newFile) => writeFile(newFile, newBytes, { flag: 'wx' }),
    }),
  );
  return newBytes;
}

/** Makes a sidecar that holds only the rating, and returns what it holds. */
async function addSidecar({ file, stars, writer }: RatingInSidecar): Promise<Buffer> {
  const bytes = withSidecarRating(null, stars);
  try {
    requireWritten(await writer.addFile(file, bytes));
  } catch (error) {
    if (isNameTaken(error)) {
      throw new Error('Another app just made its sidecar. Try again.', { cause: error });
    }
    throw error;
  }
  return bytes;
}
