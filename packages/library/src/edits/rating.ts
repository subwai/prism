import { writeRatingIntoFile } from '#disk/rating-file';
import { ENTRY_GONE } from '#disk/refusal-messages';
import { requireEntryId, requireRating } from '#library/input-checks';
import type { PhotoLibrary } from '#library/library';
import { type ByteRange, readExif, thumbnailKey } from '@prism/media';
import {
  keepsRatingInFile,
  LIBRARY_FOLDER_ID,
  OneAfterAnotherPerKey,
  parentIdOf,
  type PhotoEntry,
  type Rating,
} from '@prism/shared';

/**
 * Gives a rewritten file's thumbnail its new key, the key of the file as rewritten, so it isn't
 * made again: the desktop app copies it in its thumbnail cache, Prism Host in its packed store.
 */
export type CarryThumbnail = (keys: { from: string; to: string }) => Promise<void>;

/** What a rating changes, and where. */
export interface RatingRequest {
  /** The library the entry is in. */
  library: PhotoLibrary;
  /** Where a photo's or video's thumbnail carries over to its rewritten file. */
  carryThumbnail: CarryThumbnail;
  entryId: string;
  /** The rating to give it, or `null` to take its rating away. */
  stars: Rating | null;
}

/**
 * Ratings under way, by entry: a rating waits for the one before it of the same entry, so two
 * quick ones never rewrite a file at once and the last one chosen is the one it keeps. A worker
 * serves one library, so this is the module's.
 */
const ratingsInTurn = new OneAfterAnotherPerKey<string>();

/** `entry` rated `stars`, or with `null` unrated. */
function withRating(entry: PhotoEntry, stars: Rating | null): PhotoEntry {
  const { rating: _old, ...rest } = entry;
  return stars === null ? rest : { ...rest, rating: stars };
}

/** A rated entry plus the exact byte ranges written in its file (`null` for folders or whole rewrites). */
export interface RatedEntry {
  entry: PhotoEntry;
  changedRanges: ByteRange[] | null;
}

/**
 * Rates the photo or video `entry` in its own file. Its pixels and frames stay as they were, so
 * its thumbnail, a video's from its opening frame, carries over to the file as rewritten, and the
 * library notes the rewrite as seen.
 */
async function rateInFile(
  { library, carryThumbnail, stars }: RatingRequest,
  entry: PhotoEntry,
): Promise<RatedEntry> {
  const file = await library.resolve(entry.id);
  const { before, after, changedRanges } = await writeRatingIntoFile({
    file,
    stars,
    writer: library.writer,
  });
  const exif = await readExif(file);
  const isVideo = entry.kind === 'video';
  await carryThumbnail({
    from: thumbnailKey({ file, info: before }, isVideo),
    to: thumbnailKey({ file, info: after }, isVideo),
  }).catch(() => null);
  const now = (await library.entryAt(entry.id, entry.parentId)) ?? entry;
  library.storeRewrite(now, after, {
    exif,
    id: entry.id,
    modifiedMs: after.mtimeMs,
    size: after.size,
  });
  return { changedRanges, entry: { ...withRating(now, exif.rating ?? null), exif } };
}

async function applyRating(request: RatingRequest): Promise<RatedEntry> {
  const { library, entryId, stars } = request;
  const entry = await library.entryAt(entryId, parentIdOf(entryId));
  if (!entry) {
    throw new Error(ENTRY_GONE);
  }
  if (keepsRatingInFile(entry)) {
    return rateInFile(request, entry);
  }
  await library.keepRating(entryId, stars);
  return { changedRanges: null, entry: withRating(entry, stars) };
}

/**
 * Rates an entry of its library, returning both the updated entry and the exact byte ranges
 * written in its file (`null` when rewritten whole or for a folder).
 */
export function rateEntryWithRanges(request: RatingRequest): Promise<RatedEntry> {
  const { entryId, stars } = request;
  requireEntryId(entryId);
  requireRating(stars);
  if (entryId === LIBRARY_FOLDER_ID) {
    return Promise.reject(new Error('The open folder can’t be rated here.'));
  }
  return ratingsInTurn.run(entryId, () => applyRating(request));
}

/**
 * Rates an entry of its library, or with `null` takes its rating away: a photo's or video's is
 * written into its file, and a folder's kept in the ratings file. Resolves with the entry as
 * rated, which the window shows at once.
 */
export function rateEntry(request: RatingRequest): Promise<PhotoEntry> {
  return rateEntryWithRanges(request).then(({ entry }) => entry);
}
