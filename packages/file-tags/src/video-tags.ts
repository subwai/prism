import {
  matroskaKeywordChanges,
  readMatroskaKeywords,
  refuseInvalidMatroskaKeywords,
} from '#matroska/matroska-keywords';
import { editMatroskaTags, type MatroskaChanges, readMatroskaTags } from '#matroska/matroska-tags';
import type { ByteRange } from '#photos/photo-rating';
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
import { matroskaSiteCountChanges, readMatroskaSiteCounts, withXmpSiteCounts } from '#site-counts';
import { starsFrom } from '#stars';
import {
  checkWrittenTags,
  type FileTags,
  hasAnyChange,
  onceEach,
  percentFor,
  refuseInvalidChanges,
  type TagChanges,
} from '#tags';
import { refuse } from '#tags-error';
import { type PositionedFile, WindowedFile } from '#windowed-file';
import { readXmpTags, withXmpRating } from '#xmp-tags';
import { open } from 'node:fs/promises';
import path from 'node:path';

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

/**
 * The tags of an MP4, MOV or M4V file: the rating from XMP's `xmp:Rating`, and the keywords from
 * XMP's `dc:subject` and the Xtra box's `WM/Category`. A site's rating is marked by
 * `MicrosoftPhoto:Rating` in the XMP, which ExifTool calls `RatingPercent`. Windows' `WM/SharedUserRating` is not read.
 * The site's counts are in the same XMP packet.
 */
async function readQuickTimeFileTags(file: WindowedFile): Promise<FileTags> {
  const { packet, xtra } = await readQuickTimeTags(file);
  const tags = readXmpTags(packet);
  return { ...tags, keywords: onceEach([...tags.keywords, ...readStrings(xtra, CATEGORY)]) };
}

/**
 * The tags of a WebM or Matroska file: the rating from the whole-file Tag's `RATING`, a decimal
 * such as "3.5" rounded, and whether a site gave it from `RATING_SOURCE`. The keywords, from
 * `KEYWORDS`, and the site's counts are SimpleTags of the same Tag.
 */
async function readMatroskaFileTags(file: WindowedFile): Promise<FileTags> {
  const tags = await readMatroskaTags(file);
  const rating = starsFrom(tags.get(MATROSKA_RATING)?.[0]);
  const siteCounts = readMatroskaSiteCounts(tags);
  return {
    isRatedBySite: tags.get(MATROSKA_RATING_SOURCE)?.[0] === 'site',
    keywords: onceEach(readMatroskaKeywords(tags)),
    ...(rating === undefined ? {} : { rating }),
    ...(siteCounts === undefined ? {} : { siteCounts }),
  };
}

/** Reads `file`'s tags with a few small reads that never reach its frames. */
export async function readFileTags(file: string): Promise<FileTags> {
  layoutOf(file);
  const handle = await open(file, 'r');
  try {
    return await readFileTagsFromOpenFile({
      file: handle,
      name: file,
      size: (await handle.stat()).size,
    });
  } finally {
    await handle.close();
  }
}

/** QuickTime edit: XMP `xmp:Rating` + `WM/SharedUserRating`, Xtra `WM/Category`, XMP site counts. */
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
    [MATROSKA_RATING]: rating === null ? [] : [String(rating)],
    [MATROSKA_RATING_SOURCE]: rating !== null && source === 'site' ? ['site'] : [],
  };
}

/** The changes to a WebM or Matroska file's whole-file Tag that `changes` makes. */
function matroskaChanges(changes: TagChanges): MatroskaChanges {
  const { keywords, siteCounts } = changes;
  return {
    ...matroskaRatingChanges(changes),
    ...(keywords === undefined ? {} : matroskaKeywordChanges(onceEach(keywords))),
    ...(siteCounts === undefined ? {} : matroskaSiteCountChanges(siteCounts)),
  };
}

/** Refuses `changes` this package can't make to a file laid out as `layout`. */
function refuseImpossible(layout: Layout, changes: TagChanges) {
  refuseInvalidChanges(changes);
  if (changes.keywords !== undefined && layout === 'matroska') {
    refuseInvalidMatroskaKeywords(changes.keywords);
  }
}

/** An already-open video file whose tags are read or written through one handle. */
export interface OpenTagFile {
  name: string;
  file: PositionedFile;
  size: number;
}

/** Reads the tags of `openFile` through its open handle, without opening a second handle. */
export function readFileTagsFromOpenFile({ file, name, size }: OpenTagFile): Promise<FileTags> {
  const opened = new WindowedFile(file, size);
  return layoutOf(name) === 'quicktime'
    ? readQuickTimeFileTags(opened)
    : readMatroskaFileTags(opened);
}

/**
 * Makes `changes` to an already-open video's tags through `file` (for example under the narrow
 * write lock), writing a few KB in place or at its end and reading back through the same handle.
 * Returns the byte ranges written.
 */
export async function writeFileTagsToOpenFile(
  openFile: OpenTagFile & { changes: TagChanges },
): Promise<ByteRange[]> {
  const { changes, file, name, size } = openFile;
  const layout = layoutOf(name);
  refuseImpossible(layout, changes);
  if (!hasAnyChange(changes)) {
    return [];
  }
  const opened = new WindowedFile(file, size);
  await (layout === 'quicktime'
    ? editQuickTimeTags(opened, quickTimeEdit(changes))
    : editMatroskaTags(opened, matroskaChanges(changes)));
  checkWrittenTags(await readFileTagsFromOpenFile({ file, name, size: opened.size }), changes);
  return [...opened.writtenRanges];
}

/** Makes `changes` to `file`'s tags in place or at its end, then reads them back to check them. */
export async function writeFileTags(file: string, changes: TagChanges): Promise<void> {
  const layout = layoutOf(file);
  refuseImpossible(layout, changes);
  if (!hasAnyChange(changes)) {
    return;
  }
  const handle = await open(file, 'r+');
  try {
    await writeFileTagsToOpenFile({
      changes,
      file: handle,
      name: file,
      size: (await handle.stat()).size,
    });
  } finally {
    await handle.close();
  }
}
