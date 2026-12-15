import { readFileTags, writeFileTags } from '@prism/file-tags';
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

/**
 * Adds a keyword to the video `file`, or takes one out, ignoring case, and leaves its other
 * keywords as they are. Writes nothing if the file already has it, or lacks it. The tags go in at
 * their own length or at the end of the file, never moving its frames; see `@prism/file-tags`.
 */
export async function changeVideoKeyword(file: string, change: KeywordChange): Promise<void> {
  if (!canHoldKeywords(file)) {
    throw new Error('Keywords can only be written into MP4, MOV and M4V videos.');
  }
  const { keywords } = await readFileTags(file);
  const wanted = change.keyword.trim().toLocaleLowerCase();
  const others = keywords.filter((keyword) => keyword.trim().toLocaleLowerCase() !== wanted);
  const hasIt = others.length < keywords.length;
  if ((change.action === 'add') === hasIt) {
    return;
  }
  await writeFileTags(file, {
    keywords: change.action === 'add' ? [...keywords, change.keyword.trim()] : others,
  });
}
