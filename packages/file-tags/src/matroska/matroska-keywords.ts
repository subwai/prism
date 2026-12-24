import type { MatroskaChanges, MatroskaTags } from '#matroska/matroska-tags';
import { refuse } from '#tags-error';

// The keywords of Matroska and WebM files, in the whole-file SimpleTag `KEYWORDS`.
//
// They are written as one list, `beach,sea`. The Matroska tagging specification allows that for
// `KEYWORDS`, but recommends a SimpleTag for each keyword. The list is used here because other
// programs lose keywords kept apart: of several SimpleTags with one name, ffmpeg keeps only the
// last, so copying the video with it would drop the others, and ExifTool shows only the first
// unless asked for duplicates. Both forms are read, as other programs may write either.
//
// The list has no way to say that a comma is part of a keyword: "Paris, France" would be read as
// two, by this package and by others. So a keyword with a comma is refused rather than split.

const KEYWORDS = 'KEYWORDS';
const SEPARATOR = ',';

/** The keywords in a file's whole-file SimpleTags, from every `KEYWORDS`, each split at commas. */
export function readMatroskaKeywords(tags: MatroskaTags): string[] {
  return (tags.get(KEYWORDS) ?? []).flatMap((list) => list.split(SEPARATOR));
}

/** The change to the whole-file SimpleTags that sets `keywords`, or takes them out if empty. */
export function matroskaKeywordChanges(keywords: string[]): MatroskaChanges {
  return { [KEYWORDS]: keywords.length === 0 ? null : keywords.join(SEPARATOR) };
}

/** Refuses `keywords` that wouldn't read back from a Matroska file as they were given. */
export function refuseInvalidMatroskaKeywords(keywords: string[]): void {
  for (const keyword of keywords) {
    if (keyword.includes(SEPARATOR)) {
      refuse(
        `The keyword “${keyword}” has a comma, which separates keywords in a WebM or Matroska file.`,
      );
    }
    // A string in the file is UTF-8 and ends at its first NUL. Half of a surrogate pair, such as
    // an emoji cut in two, has no UTF-8 form.
    if (keyword.includes('\0') || !keyword.isWellFormed()) {
      refuse('A keyword has characters a WebM or Matroska file can’t hold.');
    }
  }
}
