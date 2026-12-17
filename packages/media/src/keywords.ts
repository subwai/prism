import {
  type ByteRange,
  type PositionedFile,
  readFileTagsFromOpenFile,
  writeFileTagsToOpenFile,
} from '@prism/file-tags';
import path from 'node:path';

/** The videos whose keywords Prism can write: MP4, MOV and M4V, in their Xtra box. */
const KEYWORD_EXTENSIONS = new Set(['.m4v', '.mov', '.mp4']);

/**
 * Whether Prism can write keywords into `file`. Only MP4, MOV and M4V videos for now: there is no
 * writer yet for keywords in photos, and WebM and Matroska files keep none Prism reads.
 */
export function canHoldKeywords(file: string): boolean {
  return KEYWORD_EXTENSIONS.has(path.extname(file).toLowerCase());
}

/** One keyword to add to a file, or take out of it. */
export interface KeywordChange {
  action: 'add' | 'remove';
  keyword: string;
}

/** The updated keyword list after applying `change`, or `null` if nothing changes. */
function updatedKeywords(keywords: readonly string[], change: KeywordChange): string[] | null {
  const wanted = change.keyword.trim().toLocaleLowerCase();
  const others = keywords.filter((keyword) => keyword.trim().toLocaleLowerCase() !== wanted);
  const hasIt = others.length < keywords.length;
  if ((change.action === 'add') === hasIt) {
    return null;
  }
  return change.action === 'add' ? [...keywords, change.keyword.trim()] : others;
}

/** Result of changing a keyword in an open video file. */
export interface KeywordWriteResult {
  changed: boolean;
  /** The byte ranges written, empty if the video already held the keyword state. */
  changedRanges: ByteRange[];
}

/**
 * Adds or removes a keyword in an already-open video through one handle (such as under the narrow
 * write lock), reading and writing through that handle alone. Returns whether the file changed
 * and which byte ranges were written.
 */
export async function changeVideoKeywordInOpenFile({
  change,
  file,
  name,
  size,
}: {
  file: PositionedFile;
  name: string;
  size: number;
  change: KeywordChange;
}): Promise<KeywordWriteResult> {
  if (!canHoldKeywords(name)) {
    throw new Error('Keywords can only be written into MP4, MOV and M4V videos.');
  }
  const { keywords } = await readFileTagsFromOpenFile({ file, name, size });
  const next = updatedKeywords(keywords, change);
  if (next === null) {
    return { changed: false, changedRanges: [] };
  }
  const changedRanges = await writeFileTagsToOpenFile({
    changes: { keywords: next },
    file,
    name,
    size,
  });
  return { changed: true, changedRanges };
}
