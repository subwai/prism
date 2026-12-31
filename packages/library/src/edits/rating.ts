import { writeRatingIntoFile } from '#disk/rating-file';
import { ENTRY_GONE } from '#disk/refusal-messages';
import { type RatedSidecar, rateInSidecar } from '#edits/rate-in-sidecar';
import { requireEntryId, requireRating } from '#library/input-checks';
import type { PhotoLibrary } from '#library/library';
import { type ByteRange, readExif, thumbnailKey } from '@prism/media';
import {
  isRaw,
  keepsRatingInFile,
  LIBRARY_FOLDER_ID,
  parentIdOf,
  type PhotoEntry,
  type Rating,
  withRating,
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

/** A rated entry, and what was written for it. */
export interface RatedEntry {
  entry: PhotoEntry;
  /** The bytes written in its own file: `null` if rewritten whole, or for a folder. */
  changedRanges: ByteRange[] | null;
  /** The sidecar its rating was written into, if it is kept in one, as a RAW photo's is. */
  sidecar: RatedSidecar | null;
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
  const adjustments = await library.adjustmentsOf(entry.id);
  const isVideo = entry.kind === 'video';
  await carryThumbnail({
    from: thumbnailKey({ adjustments, file, info: before }, isVideo),
    to: thumbnailKey({ adjustments, file, info: after }, isVideo),
  }).catch(() => null);
  const now = (await library.entryAt(entry.id, entry.parentId)) ?? entry;
  await library.storeRewrite(now, after, {
    exif,
    id: entry.id,
    modifiedMs: after.mtimeMs,
    size: after.size,
  });
  return {
    changedRanges,
    entry: { ...withRating(now, exif.rating ?? null), exif },
    sidecar: null,
  };
}

/**
 * Rates the RAW photo `entry` in its sidecar, as no byte of a camera's RAW file is ever changed. The
 * entry comes back as the catalog shows it now: a photo rated in the camera has that rating again
 * once its sidecar has none.
 */
async function rateRaw({ library, stars }: RatingRequest, entry: PhotoEntry): Promise<RatedEntry> {
  const sidecar = await rateInSidecar(library, entry.id, stars);
  return {
    changedRanges: [],
    entry: (await library.listedEntry(entry.id)) ?? withRating(entry, stars),
    sidecar,
  };
}

async function applyRating(request: RatingRequest): Promise<RatedEntry> {
  const { library, entryId, stars } = request;
  const entry = await library.entryAt(entryId, parentIdOf(entryId));
  if (!entry) {
    throw new Error(ENTRY_GONE);
  }
  if (entry.kind === 'image' && isRaw(entry.name)) {
    return rateRaw(request, entry);
  }
  if (keepsRatingInFile(entry)) {
    return rateInFile(request, entry);
  }
  await library.keepRating(entryId, stars);
  return { changedRanges: null, entry: withRating(entry, stars), sidecar: null };
}

/**
 * Rates an entry of its library, after the ratings before it of the same entry, so the last one
 * chosen is the one it keeps. Returns the updated entry, and what was written on the disk.
 */
export function rateEntryWithRanges(request: RatingRequest): Promise<RatedEntry> {
  const { entryId, library, stars } = request;
  requireEntryId(entryId);
  requireRating(stars);
  if (entryId === LIBRARY_FOLDER_ID) {
    return Promise.reject(new Error('The open folder can’t be rated here.'));
  }
  return library.rewrite(entryId, () => applyRating(request));
}

/**
 * Rates an entry of its library, or with `null` takes its rating away: a photo's or video's is
 * written into its file, or a RAW photo's into its sidecar, and a folder's kept in the ratings
 * file. Resolves with the entry as rated, which the window shows at once.
 */
export function rateEntry(request: RatingRequest): Promise<PhotoEntry> {
  return rateEntryWithRanges(request).then(({ entry }) => entry);
}
