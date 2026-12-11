import { refusalMessages } from '#disk/refusal-messages';
import { swapInNewFile, swapPathBeside } from '#disk/swap-in-file';
import { rewritePhotoWithRating, writeRating } from '@prism/media';
import { debug, errorMessage, type Rating } from '@prism/shared';
import { constants, type Stats } from 'node:fs';
import { copyFile, rm, stat } from 'node:fs/promises';

const FAILURE_MESSAGES = refusalMessages('change');

const log = debug('worker:ratings');

/** The photo or video file's size and times, from just before and just after its rating was written. */
export interface RatingRewrite {
  before: Stats;
  after: Stats;
}

/**
 * Writes `stars` into a new copy of the photo at `file`, which `before` describes, and swaps the
 * copy in for it. For a photo whose rating can't be written in place: the photo itself is never
 * written, so a write that stops partway can't damage it.
 */
async function rateThroughNewFile(file: string, stars: Rating | null, before: Stats) {
  const copy = swapPathBeside(file, 'new');
  await copyFile(file, copy, constants.COPYFILE_EXCL);
  try {
    await rewritePhotoWithRating(copy, stars);
    const swap = await swapInNewFile(file, copy, before);
    if (swap.kind === 'swapped-old-left') {
      // The rating is in the photo; only the old copy is left, hidden, beside it.
      log('rated %s, but left its old file at %s: %s', file, swap.oldFile, String(swap.error));
    }
  } finally {
    // Gone once swapped in; otherwise not needed.
    await rm(copy, { force: true });
  }
}

/**
 * Writes `stars` into the photo or video at `file`, in place where it can, else through a new
 * copy swapped in, saying why in words if the system refuses.
 */
async function writeRatingOrExplain(file: string, stars: Rating | null, before: Stats) {
  try {
    const written = await writeRating(file, stars);
    if (written.kind === 'needs-new-file') {
      await rateThroughNewFile(file, stars, before);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    throw new Error(FAILURE_MESSAGES[code] ?? `It could not be rated: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

/**
 * Writes `stars` into the photo or video at `file`, or with `null` takes its rating out. Returns the file
 * as it was before and after, which name its thumbnail before and after the rewrite.
 */
export async function writeRatingIntoFile(
  file: string,
  stars: Rating | null,
): Promise<RatingRewrite> {
  const before = await stat(file);
  await writeRatingOrExplain(file, stars, before);
  const after = await stat(file);
  return { after, before };
}
