import { editMatroskaTags, type MatroskaChanges, readMatroskaTags } from '#matroska-tags';
import { editQuickTimeTags, type QuickTimeEdit, readQuickTimeTags } from '#quicktime-tags';
import { percentOf, type Stars, starsFrom } from '#stars';
import { refuse, TagsError } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { RATING, RATING_PERCENT, readSubjects, readValue, withValue } from '#xmp-packet';
import { CATEGORY, readStrings, SHARED_USER_RATING, withNumber, withStrings } from '#xtra-box';
import { open } from 'node:fs/promises';
import path from 'node:path';

export type { Stars } from '#stars';
export { TagsError } from '#tags-error';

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
 */
async function readQuickTimeFileTags(file: WindowedFile): Promise<FileTags> {
  const { packet, xtra } = await readQuickTimeTags(file);
  const rating = packet === null ? undefined : starsFrom(readValue(packet, RATING));
  return {
    isRatedBySite: packet !== null && readValue(packet, RATING_PERCENT) !== undefined,
    keywords: onceEach([...(packet ? readSubjects(packet) : []), ...readStrings(xtra, CATEGORY)]),
    ...(rating === undefined ? {} : { rating }),
  };
}

/**
 * The tags of a WebM or Matroska file: the rating from the whole-file Tag's `RATING`, a decimal
 * such as "3.5" rounded, and whether a site gave it from `RATING_SOURCE`. It keeps no keywords
 * this package reads.
 */
async function readMatroskaFileTags(file: WindowedFile): Promise<FileTags> {
  const values = await readMatroskaTags(file);
  const rating = starsFrom(values.get(MATROSKA_RATING));
  return {
    isRatedBySite: values.get(MATROSKA_RATING_SOURCE) === 'site',
    keywords: [],
    ...(rating === undefined ? {} : { rating }),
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

/**
 * The edit of an MP4, MOV or M4V file's tags that rates it `rating`, or unrates it with `null`:
 * `xmp:Rating`, and `WM/SharedUserRating` as Windows' percentage, which Explorer shows as its
 * stars. `MicrosoftPhoto:Rating`, the percentage, marks a site's rating, so the person's takes it out.
 */
function quickTimeRating(rating: Stars | null, source: RatingSource): QuickTimeEdit {
  const percent = rating === null ? null : percentOf(rating);
  return {
    xmp: (packet) =>
      withValue(
        withValue(packet, RATING, rating),
        RATING_PERCENT,
        source === 'site' ? percent : null,
      ),
    xtra: (entries) => withNumber(entries, SHARED_USER_RATING, percent),
  };
}

/**
 * The changes to a WebM or Matroska file's whole-file Tag that rate it `rating`, or unrate it
 * with `null`: `RATING`, as the stars' digit, and `RATING_SOURCE`, `site` for a site's rating,
 * which the person's takes out.
 */
function matroskaRating(rating: Stars | null, source: RatingSource): MatroskaChanges {
  return {
    [MATROSKA_RATING]: rating === null ? null : String(rating),
    [MATROSKA_RATING_SOURCE]: rating !== null && source === 'site' ? 'site' : null,
  };
}

/**
 * Rates `file` `rating`, or unrates it with `null`, writing a few KB in place or at its end and
 * never moving its frames, then reads the rating back to check it. A site's rating is marked as
 * one; the person's rating takes the mark out. Rejects with a `TagsError`, having changed
 * nothing, for a file whose tags can't be written safely.
 */
export async function writeRating(
  file: string,
  rating: Stars | null,
  source: RatingSource = 'user',
): Promise<void> {
  const layout = layoutOf(file);
  await withFile(file, 'r+', (opened) =>
    layout === 'quicktime'
      ? editQuickTimeTags(opened, quickTimeRating(rating, source))
      : editMatroskaTags(opened, matroskaRating(rating, source)),
  );
  const written = await readFileTags(file);
  const isRatedBySite = rating !== null && source === 'site';
  if (written.rating !== (rating ?? undefined) || written.isRatedBySite !== isRatedBySite) {
    throw new TagsError('The rating didn’t read back as it was written.');
  }
}

/**
 * Keeps `keywords` as an MP4, MOV or M4V file's categories, in the Xtra box's `WM/Category`,
 * which Windows Explorer shows, or takes them out if there are none. XMP's `dc:subject` is left
 * as it is. WebM and Matroska files are refused: this package writes no keywords into them.
 */
export async function writeKeywords(file: string, keywords: string[]): Promise<void> {
  if (layoutOf(file) !== 'quicktime') {
    refuse('Keywords can’t be written into a WebM or Matroska file.');
  }
  await withFile(file, 'r+', (opened) =>
    editQuickTimeTags(opened, {
      xmp: (packet) => packet,
      xtra: (entries) => withStrings(entries, CATEGORY, onceEach(keywords)),
    }),
  );
}
