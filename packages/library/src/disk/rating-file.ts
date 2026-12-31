import { statExactly } from '#disk/exact-stats';
import { refusalMessages } from '#disk/refusal-messages';
import type { SafeWriter, WriteResult } from '#disk/safe-write/safe-writer';
import {
  type ByteRange,
  type FileStats,
  mediaKind,
  planPhotoRating,
  writeNewPhotoWithRating,
  writeVideoRatingToOpenFile,
} from '@prism/media';
import { errorMessage, type Rating, ratingRefusal } from '@prism/shared';

const FAILURE_MESSAGES = refusalMessages('change');

/**
 * The photo or video file's size and times, from just before and just after its rating was
 * written, plus the exact byte ranges changed (or `null` when the file was rewritten whole).
 */
export interface RatingRewrite {
  before: FileStats;
  after: FileStats;
  changedRanges: ByteRange[] | null;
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
function requireWritten(result: WriteResult) {
  switch (result.kind) {
    case 'written':
    case 'swapped': {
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
 * writer: in place where its XMP has room, else in a new copy atomically renamed into place.
 */
async function ratePhoto(
  { file, stars, writer }: RatingInFile,
  before: FileStats,
): Promise<ByteRange[] | null> {
  const expected = { mtimeMs: before.mtimeMs, size: before.size };
  const inPlace = await writer.changeInPlace({
    expected,
    file,
    planChanges: ({ file: opened, size }) =>
      planPhotoRating({ file: opened, name: file, rating: stars, size }),
  });
  if (inPlace.kind !== 'needs-new-file') {
    requireWritten(inPlace);
    return inPlace.kind === 'written' ? inPlace.changedRanges : null;
  }
  const swap = await writer.swapInNewFile({
    expected,
    file,
    writeNewFile: (newFile) => writeNewPhotoWithRating({ newFile, photo: file, rating: stars }),
  });
  requireWritten(swap);
  return null;
}

/**
 * Writes `stars` into the video at `file` under the narrow write lock, so concurrent writers
 * (such as a Mac over SMB and a primary host) wait their turn rather than racing on appended boxes.
 */
async function rateVideo({ file, stars, writer }: RatingInFile): Promise<ByteRange[]> {
  const result = await writer.withWriteLock(file, async (opened) => {
    const changedRanges = await writeVideoRatingToOpenFile({
      ...opened,
      name: file,
      rating: stars,
    });
    return { changed: changedRanges.length > 0, value: changedRanges };
  });
  if (result.kind === 'busy') {
    throw new Error('Another app is writing it. Try again in a moment.');
  }
  return result.value;
}

/**
 * Writes `stars` into the photo or video, saying why in words if the system refuses. Both photos
 * and videos take the narrow write lock through the library's safe writer.
 */
async function writeRatingOrExplain(
  rating: RatingInFile,
  before: FileStats,
): Promise<ByteRange[] | null> {
  try {
    return await (mediaKind(rating.file) === 'video'
      ? rateVideo(rating)
      : ratePhoto(rating, before));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    throw new Error(FAILURE_MESSAGES[code] ?? `It could not be rated: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

/**
 * Writes `stars` into the photo or video at `file`, or with `null` takes its rating out. Returns
 * the file as it was before and after, which name its thumbnail before and after the rewrite,
 * along with the exact byte ranges changed (or `null` if rewritten whole). A RAW photo is refused,
 * as Prism never writes into one.
 */
export async function writeRatingIntoFile(rating: RatingInFile): Promise<RatingRewrite> {
  const refusal = ratingRefusal({ kind: 'image', name: rating.file });
  if (refusal) {
    throw new Error(refusal);
  }
  const before = await statExactly(rating.file);
  const changedRanges = await writeRatingOrExplain(rating, before);
  const after = await statExactly(rating.file);
  return { after, before, changedRanges };
}
