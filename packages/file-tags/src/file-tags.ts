import { canTagPhoto } from '#photos/format-tags';
import { writePhotoRating } from '#photos/photo-rating';
import { readPhotoTags } from '#photos/photo-tags';
import { replacePhotoWithTags } from '#photos/replace-photo';
import {
  type FileTags,
  hasAnyChange,
  onceEach,
  refuseInvalidChanges,
  type TagChanges,
  type TagOptions,
} from '#tags';
import { canTagVideo, readVideoTags, writeVideoTags } from '#video-tags';

// The whole of what other programs use: the same three functions for every photo and video.

/** What `writeTags` changes. Whatever is left out stays as it is. */
export type TagWrite = TagChanges & {
  /** Keywords to add to those the file has, or to `keywords`. */
  addKeywords?: string[];
  /** Keywords to take out, whatever their case. */
  removeKeywords?: string[];
};

/** Whether `file` is of a kind that can hold tags, by its extension. */
export function canHoldTags(file: string): boolean {
  return canTagVideo(file) || canTagPhoto(file);
}

/** Reads the tags a photo or video keeps in its file. */
export function readTags(file: string, options: TagOptions = {}): Promise<FileTags> {
  return canTagVideo(file) ? readVideoTags(file) : readPhotoTags(file, options);
}

/** `keywords` without `removed` and then with `added`, once each whatever their case. */
function withKeywordChanges(
  keywords: string[],
  { added, removed }: { added: string[]; removed: string[] },
): string[] {
  const out = new Set(onceEach(removed).map((keyword) => keyword.toLocaleLowerCase()));
  const kept = onceEach(keywords).filter((keyword) => !out.has(keyword.toLocaleLowerCase()));
  return onceEach([...kept, ...added]);
}

/** The whole list of keywords `file` is to have, or `undefined` if they stay as they are. */
async function newKeywordsOf(
  file: string,
  { addKeywords: added = [], keywords, removeKeywords: removed = [] }: TagWrite,
  options: TagOptions,
): Promise<string[] | undefined> {
  if (added.length === 0 && removed.length === 0) {
    return keywords;
  }
  const before = keywords ?? (await readTags(file, options)).keywords;
  const after = withKeywordChanges(before, { added, removed });
  const isSame =
    after.length === before.length && after.every((each, index) => each === before[index]);
  return isSame ? keywords : after;
}

/** Writes a photo's rating in place, changing a few bytes at most, and says whether it could. */
async function writeRatingInPlace(photo: string, changes: TagChanges): Promise<boolean> {
  const { keywords, rating, siteCounts, source } = changes;
  const isOnlyRating = keywords === undefined && siteCounts === undefined && source !== 'site';
  if (rating === undefined || !isOnlyRating) {
    return false;
  }
  return (await writePhotoRating(photo, rating)).kind === 'in-place';
}

/**
 * Changes the tags a photo or video keeps in its file, and reads them back to check them. The
 * picture and sound stay as they are. Rejects with a `TagsError` that says why if the file can't be
 * changed safely, leaving it as it was.
 */
export async function writeTags(
  file: string,
  write: TagWrite,
  options: TagOptions = {},
): Promise<void> {
  const { addKeywords: _added, removeKeywords: _removed, ...rest } = write;
  const keywords = await newKeywordsOf(file, write, options);
  const changes: TagChanges = { ...rest, keywords };
  if (canTagVideo(file)) {
    await writeVideoTags(file, changes);
    return;
  }
  refuseInvalidChanges(changes);
  if (hasAnyChange(changes) && !(await writeRatingInPlace(file, changes))) {
    await replacePhotoWithTags(file, changes, options);
  }
}
