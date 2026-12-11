import { editMatroskaTags, type MatroskaChanges, readMatroskaTags } from '#matroska/matroska-tags';
import {
  editQuickTimeTags,
  type QuickTimeEdit,
  readQuickTimeTags,
} from '#quicktime/quicktime-tags';
import {
  CATEGORY,
  readStrings,
  SHARED_USER_RATING,
  withNumber,
  withStrings,
} from '#quicktime/xtra-box';
import {
  areSameSiteCounts,
  matroskaSiteCountChanges,
  readMatroskaSiteCounts,
  readXmpSiteCounts,
  refuseInvalidSiteCounts,
  type SiteCounts,
  withXmpSiteCounts,
} from '#site-counts';
import { percentOf, type Stars, starsFrom } from '#stars';
import { refuse, TagsError } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { RATING, RATING_PERCENT, readSubjects, readValue, withValue } from '#xmp-packet';
import { open } from 'node:fs/promises';
import path from 'node:path';

export {
  type ByteChange,
  type ByteRange,
  type PhotoRatingPlan,
  type PhotoRatingWrite,
  type PhotoToRate,
  planPhotoRating,
  writePhotoRating,
} from '#photos/photo-rating';
export { readXmpSiteCounts, type SiteCounts } from '#site-counts';
export type { Stars } from '#stars';
export { TagsError } from '#tags-error';
export type { PositionedFile } from '#windowed-file';

/** Who gave a rating: the person, or the site a file came from. */
export type RatingSource = 'user' | 'site';

/** The tags a video keeps in its own file. */
export interface FileTags {
  /** Its rating, if it has one. */
  rating?: Stars;
  /** Whether the rating was a site's rather than the person's. */
  isRatedBySite: boolean;
  /** Its keywords, once each whatever their case, in the order the file gives them. */
  keywords: string[];
  /** What the site it came from counted of it, if the file says when they were counted. */
  siteCounts?: SiteCounts;
}

/** How a file's tags are laid out: as ISO-BMFF boxes, or as Matroska's EBML elements. */
type Layout = 'quicktime' | 'matroska';

const LAYOUTS = new Map<string, Layout>([
  ['.m4v', 'quicktime'],
  ['.mkv', 'matroska'],
  ['.mov', 'quicktime'],
  ['.mp4', 'quicktime'],
  ['.webm', 'matroska'],
]);

/** The Matroska SimpleTags of a rating, and of the mark that a site gave it. */
const MATROSKA_RATING = 'RATING';
const MATROSKA_RATING_SOURCE = 'RATING_SOURCE';

/** Whether this package reads and writes the tags of `file`, by its extension. */
export function hasTagsInFile(file: string): boolean {
  return LAYOUTS.has(path.extname(file).toLowerCase());
}

function layoutOf(file: string): Layout {
  const layout = LAYOUTS.get(path.extname(file).toLowerCase());
  if (!layout) {
    refuse(`Tags can’t be kept in a ${path.extname(file) || 'file without an extension'}.`);
  }
  return layout;
}

/** Runs `work` on `file` opened to read, or to write as well, and closes it after. */
async function withFile<Result>(
  file: string,
  mode: 'r' | 'r+',
  work: (opened: WindowedFile) => Promise<Result>,
): Promise<Result> {
  const handle = await open(file, mode);
  try {
    return await work(new WindowedFile(handle, (await handle.stat()).size));
  } finally {
    await handle.close();
  }
}

/** `values` once each whatever their case, keeping the first spelling, in order. */
function onceEach(values: string[]): string[] {
  const kept = new Map<string, string>();
  for (const value of values.map((each) => each.trim()).filter((each) => each !== '')) {
    if (!kept.has(value.toLocaleLowerCase())) {
      kept.set(value.toLocaleLowerCase(), value);
    }
  }
  return [...kept.values()];
}

/**
 * The tags of an MP4, MOV or M4V file: the rating from XMP's `xmp:Rating`, and the keywords from
 * XMP's `dc:subject` and the Xtra box's `WM/Category`. A site's rating is marked by
 * `MicrosoftPhoto:Rating` in the XMP, which ExifTool calls `RatingPercent`. Windows' `WM/SharedUserRating` is not read.
 * The site's counts are in the same XMP packet.
 */
async function readQuickTimeFileTags(file: WindowedFile): Promise<FileTags> {
  const { packet, xtra } = await readQuickTimeTags(file);
  const rating = packet === null ? undefined : starsFrom(readValue(packet, RATING));
  const siteCounts = packet === null ? undefined : readXmpSiteCounts(packet);
  return {
    isRatedBySite: packet !== null && readValue(packet, RATING_PERCENT) !== undefined,
    keywords: onceEach([...(packet ? readSubjects(packet) : []), ...readStrings(xtra, CATEGORY)]),
    ...(rating === undefined ? {} : { rating }),
    ...(siteCounts === undefined ? {} : { siteCounts }),
  };
}

/**
 * The tags of a WebM or Matroska file: the rating from the whole-file Tag's `RATING`, a decimal
 * such as "3.5" rounded, and whether a site gave it from `RATING_SOURCE`. The site's counts are
 * SimpleTags of the same Tag. It keeps no keywords this package reads.
 */
async function readMatroskaFileTags(file: WindowedFile): Promise<FileTags> {
  const values = await readMatroskaTags(file);
  const rating = starsFrom(values.get(MATROSKA_RATING));
  const siteCounts = readMatroskaSiteCounts(values);
  return {
    isRatedBySite: values.get(MATROSKA_RATING_SOURCE) === 'site',
    keywords: [],
    ...(rating === undefined ? {} : { rating }),
    ...(siteCounts === undefined ? {} : { siteCounts }),
  };
}

/**
 * The tags `file` keeps, read with a few small reads that never reach its frames. Rejects with a
 * `TagsError` for a file laid out otherwise than its format allows, and with the system's error
 * for one that can't be read.
 */
export function readFileTags(file: string): Promise<FileTags> {
  const layout = layoutOf(file);
  return withFile(file, 'r', (opened) =>
    layout === 'quicktime' ? readQuickTimeFileTags(opened) : readMatroskaFileTags(opened),
  );
}

/** A change of rating: the stars, or `null` to take the rating out, and who gave them. */
interface RatingChange {
  rating: Stars | null;
  /** `'site'` marks a site's rating as one; the person's, the default, takes the mark out. */
  source?: RatingSource;
}

/** No change of rating, which leaves the rating, and whose it is, as they are. */
interface NoRatingChange {
  rating?: undefined;
  /** A source with no rating would mark a rating that may not be there, so it can't be given. */
  source?: undefined;
}

/**
 * What `writeFileTags` changes. What is left out is left as it is; `rating: null` takes the
 * rating out, `keywords: []` the keywords, and `siteCounts: null` the site's counts.
 */
export type TagChanges = (RatingChange | NoRatingChange) & {
  /** The keywords, which only MP4, MOV and M4V files can be given. */
  keywords?: string[];
  /** The site's counts, which replace the whole set: a count left out is taken out of the file. */
  siteCounts?: SiteCounts | null;
};

/** The Xtra box's `WM/SharedUserRating` for `rating`, or `undefined` to leave it as it is. */
function percentFor(rating: Stars | null | undefined): number | null | undefined {
  return rating === undefined || rating === null ? rating : percentOf(rating);
}

/** `packet` with `rating` set, and marked as a site's or not; `undefined` leaves it as it is. */
function withXmpRating(packet: string, { rating, source }: TagChanges): string {
  if (rating === undefined) {
    return packet;
  }
  const percent = percentFor(rating);
  const rated = withValue(packet, RATING, rating);
  return withValue(rated, RATING_PERCENT, source === 'site' ? (percent ?? null) : null);
}

/**
 * The edit of an MP4, MOV or M4V file's tags that makes `changes`:
 * - a rating sets `xmp:Rating`, and `WM/SharedUserRating` as Windows' percentage, which Explorer
 *   shows as its stars; `MicrosoftPhoto:Rating`, the percentage, marks a site's rating, so the
 *   person's takes it out;
 * - keywords set the Xtra box's `WM/Category`, which Explorer shows; XMP's `dc:subject` is left
 *   as it is;
 * - site counts set their `prismSite` properties in the XMP.
 */
function quickTimeEdit(changes: TagChanges): QuickTimeEdit {
  const { rating, keywords, siteCounts } = changes;
  const percent = percentFor(rating);
  return {
    xmp: (packet) => {
      const rated = withXmpRating(packet, changes);
      return siteCounts === undefined ? rated : withXmpSiteCounts(rated, siteCounts);
    },
    xtra: (entries) => {
      const rated =
        percent === undefined ? entries : withNumber(entries, SHARED_USER_RATING, percent);
      return keywords === undefined ? rated : withStrings(rated, CATEGORY, onceEach(keywords));
    },
  };
}

/**
 * The changes to a WebM or Matroska file's whole-file Tag that a rating makes: `RATING`, as the
 * stars' digit, and `RATING_SOURCE`, `site` for a site's rating, which the person's takes out.
 */
function matroskaRatingChanges({ rating, source }: TagChanges): MatroskaChanges {
  if (rating === undefined) {
    return {};
  }
  return {
    [MATROSKA_RATING]: rating === null ? null : String(rating),
    [MATROSKA_RATING_SOURCE]: rating !== null && source === 'site' ? 'site' : null,
  };
}

/** The changes to a WebM or Matroska file's whole-file Tag that `changes` makes. */
function matroskaChanges(changes: TagChanges): MatroskaChanges {
  const { siteCounts } = changes;
  return {
    ...matroskaRatingChanges(changes),
    ...(siteCounts === undefined ? {} : matroskaSiteCountChanges(siteCounts)),
  };
}

/** Refuses `changes` this package can't make to a file laid out as `layout`. */
function refuseImpossible(layout: Layout, changes: TagChanges) {
  if (changes.source !== undefined && changes.rating === undefined) {
    refuse('A rating’s source was given without a rating.');
  }
  if (changes.keywords !== undefined && layout === 'matroska') {
    refuse('Keywords can’t be written into a WebM or Matroska file.');
  }
  if (changes.siteCounts !== undefined && changes.siteCounts !== null) {
    refuseInvalidSiteCounts(changes.siteCounts);
  }
}

/** Checks that `file` now holds what `changes` wrote. */
async function checkWritten(file: string, { rating, source, keywords, siteCounts }: TagChanges) {
  const written = await readFileTags(file);
  const isRatingRight =
    rating === undefined ||
    (written.rating === (rating ?? undefined) &&
      written.isRatedBySite === (rating !== null && source === 'site'));
  const kept = new Set(written.keywords.map((keyword) => keyword.toLocaleLowerCase()));
  const areKeywordsRight = (keywords ?? []).every((keyword) =>
    kept.has(keyword.trim().toLocaleLowerCase()),
  );
  const areSiteCountsRight =
    siteCounts === undefined || areSameSiteCounts(written.siteCounts, siteCounts ?? undefined);
  if (!isRatingRight || !areKeywordsRight || !areSiteCountsRight) {
    throw new TagsError('The tags didn’t read back as they were written.');
  }
}

/**
 * Makes `changes` to `file`'s tags, all in one edit, writing a few KB in place or at its end and
 * never moving its frames, then reads them back to check them. What the file already holds is not
 * written again, so a call that changes nothing writes nothing. Rejects with a `TagsError`, having
 * changed nothing, for changes it can't make or a file whose tags can't be written safely.
 */
export async function writeFileTags(file: string, changes: TagChanges): Promise<void> {
  const layout = layoutOf(file);
  refuseImpossible(layout, changes);
  const { rating, keywords, siteCounts } = changes;
  if (rating === undefined && keywords === undefined && siteCounts === undefined) {
    return;
  }
  await withFile(file, 'r+', (opened) =>
    layout === 'quicktime'
      ? editQuickTimeTags(opened, quickTimeEdit(changes))
      : editMatroskaTags(opened, matroskaChanges(changes)),
  );
  await checkWritten(file, changes);
}
