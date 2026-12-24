import type { MatroskaChanges, MatroskaTags } from '#matroska/matroska-tags';
import { refuse } from '#tags-error';

// The keywords of Matroska and WebM files, in the whole-file SimpleTags named `KEYWORDS`.
//
// Each keyword is written as a SimpleTag of its own, as the Matroska tagging specification
// recommends, so a keyword can hold a comma. The specification also allows one SimpleTag with
// all of them, separated by commas, which is what other programs write. So several `KEYWORDS`
// are one keyword each, and a single one is a list, split at its commas.
//
// That leaves one keyword that would be misread: "Paris, France" with no other beside it looks
// like a list of two. It is written twice, which makes it "several", and the reader keeps each
// keyword once.

const KEYWORDS = 'KEYWORDS';
const SEPARATOR = ',';

/**
 * The keywords in a file's whole-file SimpleTags, as the file gives them: a lone keyword with a
 * comma comes twice.
 */
export function readMatroskaKeywords(tags: MatroskaTags): string[] {
  const values = tags.get(KEYWORDS) ?? [];
  return values.length === 1 ? values.flatMap((list) => list.split(SEPARATOR)) : values;
}

/** The change to the whole-file SimpleTags that sets `keywords`, or takes them out if empty. */
export function matroskaKeywordChanges(keywords: string[]): MatroskaChanges {
  const looksLikeList = keywords.length === 1 && keywords[0]?.includes(SEPARATOR);
  return { [KEYWORDS]: looksLikeList ? [...keywords, ...keywords] : keywords };
}

/**
 * Refuses `keywords` a Matroska file can't hold. A string in the file is UTF-8 and ends at its
 * first NUL. Half of a surrogate pair, such as an emoji cut in two, has no UTF-8 form.
 */
export function refuseInvalidMatroskaKeywords(keywords: string[]): void {
  if (keywords.some((keyword) => keyword.includes('\0') || !keyword.isWellFormed())) {
    refuse('A keyword has characters a WebM or Matroska file can’t hold.');
  }
}
