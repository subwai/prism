import { statExactly } from '#disk/exact-stats';
import { refusalMessages } from '#disk/refusal-messages';
import type { SafeWriter, WriteResult } from '#disk/safe-write/safe-writer';
import {
  type FileStats,
  mediaKind,
  planPhotoRating,
  rewritePhotoWithRating,
  writeVideoRatingToOpenFile,
} from '@prism/media';
import { debug, errorMessage, type Rating } from '@prism/shared';
import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';

const FAILURE_MESSAGES = refusalMessages('change');

const log = debug('worker:ratings');

/** The photo or video file's size and times, from just before and just after its rating was written. */
export interface RatingRewrite {
  before: FileStats;
  after: FileStats;
}

/** What rating one file needs: the file, the stars, and the library's writer. */
interface RatingInFile {
  file: string;
  stars: Rating | null;
  writer: SafeWriter;
}

/**
 * Throws, in words, for a write that didn't leave the rating in the photo; `writeRatingOrExplain`
 * puts "It could not be rated:" before them.
 */
function requireWritten(file: string, result: WriteResult) {
  switch (result.kind) {
    case 'written':
    case 'swapped': {
      return;
    }
    case 'swapped-aside-left': {
      // The rating is in the photo; the next recovery tries again to delete the original.
      log(
        'rated %s, but left its original at %s: %s',
        file,
        result.asideFile,
        String(result.error),
      );
      return;
    }
    case 'file-changed': {
      throw new Error(`${result.reason} Try again.`);
    }
    case 'busy': {
      throw new Error('Another app is writing it. Try again in a moment.');
    }
    case 'low-on-space': {
      throw new Error('Its disk is too full. Free up some space and try again.');
    }
    case 'needs-new-file': {
      throw new Error(result.reason);
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      result satisfies never;
    }
  }
}

/**
 * Writes `stars` into the photo at `file`, which `before` describes, through the library's safe
 * writer: in place where its XMP has room, else in a new copy swapped in for it.
 */
async function ratePhoto({ file, stars, writer }: RatingInFile, before: FileStats) {
  const expected = { mtimeMs: before.mtimeMs, size: before.size };
  const inPlace = await writer.changeInPlace({
    expected,
    file,
    planChanges: ({ file: opened, size }) =>
      planPhotoRating({ file: opened, name: file, rating: stars, size }),
  });
  if (inPlace.kind !== 'needs-new-file') {
    requireWritten(file, inPlace);
    return;
  }
  const swap = await writer.swapInNewFile({
    expected,
    file,
    writeNewFile: async (newFile) => {
      await copyFile(file, newFile, constants.COPYFILE_EXCL);
      await rewritePhotoWithRating(newFile, stars);
    },
  });
  requireWritten(file, swap);
}

/**
 * Writes `stars` into the video at `file` under the narrow write lock, so concurrent writers
 * (such as a Mac over SMB and a primary host) wait their turn rather than racing on appended boxes.
 */
async function rateVideo({ file, stars, writer }: RatingInFile) {
  const result = await writer.withWriteLock(file, async (opened) => {
    await writeVideoRatingToOpenFile({ ...opened, name: file, rating: stars });
    return true;
  });
  if (result.kind === 'busy') {
    throw new Error('Another app is writing it. Try again in a moment.');
  }
}

/**
 * Writes `stars` into the photo or video, saying why in words if the system refuses. Both photos
 * and videos take the narrow write lock through the library's safe writer.
 */
async function writeRatingOrExplain(rating: RatingInFile, before: FileStats) {
  try {
    await (mediaKind(rating.file) === 'video' ? rateVideo(rating) : ratePhoto(rating, before));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    throw new Error(FAILURE_MESSAGES[code] ?? `It could not be rated: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

/**
 * Writes `stars` into the photo or video at `file`, or with `null` takes its rating out. Returns
 * the file as it was before and after, which name its thumbnail before and after the rewrite.
 */
export async function writeRatingIntoFile(rating: RatingInFile): Promise<RatingRewrite> {
  const before = await statExactly(rating.file);
  await writeRatingOrExplain(rating, before);
  const after = await statExactly(rating.file);
  return { after, before };
}
