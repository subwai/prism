import { canTagPhoto } from '#photos/format-tags';
import { writePhotoRating } from '#photos/photo-rating';
import { readPhotoTags } from '#photos/photo-tags';
import { replacePhotoWithTags } from '#photos/replace-photo';
import { hasAnyChange, onceEach, refuseInvalidChanges, } from '#tags';
import { canTagVideo, readVideoTags, writeVideoTags } from '#video-tags';
/** Whether `file` is of a kind that can hold tags, by its extension. */
export function canHoldTags(file) {
    return canTagVideo(file) || canTagPhoto(file);
}
/** Reads the tags a photo or video keeps in its file. */
export function readTags(file, options = {}) {
    return canTagVideo(file) ? readVideoTags(file) : readPhotoTags(file, options);
}
/** `keywords` without `removed` and then with `added`, once each whatever their case. */
function withKeywordChanges(keywords, { added, removed }) {
    const out = new Set(onceEach(removed).map((keyword) => keyword.toLocaleLowerCase()));
    const kept = onceEach(keywords).filter((keyword) => !out.has(keyword.toLocaleLowerCase()));
    return onceEach([...kept, ...added]);
}
/** The whole list of keywords `file` is to have, or `undefined` if they stay as they are. */
async function newKeywordsOf(file, { addKeywords: added = [], keywords, removeKeywords: removed = [] }, options) {
    if (added.length === 0 && removed.length === 0) {
        return keywords;
    }
    const before = keywords ?? (await readTags(file, options)).keywords;
    const after = withKeywordChanges(before, { added, removed });
    const isSame = after.length === before.length && after.every((each, index) => each === before[index]);
    return isSame ? keywords : after;
}
/** Writes a photo's rating in place, changing a few bytes at most, and says whether it could. */
async function writeRatingInPlace(photo, changes) {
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
export async function writeTags(file, write, options = {}) {
    const { addKeywords: _added, removeKeywords: _removed, ...rest } = write;
    const keywords = await newKeywordsOf(file, write, options);
    const changes = { ...rest, keywords };
    if (canTagVideo(file)) {
        await writeVideoTags(file, changes);
        return;
    }
    refuseInvalidChanges(changes);
    if (hasAnyChange(changes) && !(await writeRatingInPlace(file, changes))) {
        await replacePhotoWithTags(file, changes, options);
    }
}
