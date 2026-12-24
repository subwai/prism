import { areSameSiteCounts, refuseInvalidSiteCounts } from '#site-counts';
import { percentOf } from '#stars';
import { refuse, TagsError } from '#tags-error';
/** `values` once each whatever their case, keeping the first spelling, in order. */
export function onceEach(values) {
    const kept = new Map();
    for (const value of values.map((each) => each.trim()).filter((each) => each !== '')) {
        if (!kept.has(value.toLocaleLowerCase())) {
            kept.set(value.toLocaleLowerCase(), value);
        }
    }
    return [...kept.values()];
}
/** Windows' percentage for `rating`, or `undefined` to leave it as it is. */
export function percentFor(rating) {
    return rating === undefined || rating === null ? rating : percentOf(rating);
}
/** Refuses `changes` that no file can take: a source without a rating, or impossible counts. */
export function refuseInvalidChanges({ rating, siteCounts, source }) {
    if (source !== undefined && rating === undefined) {
        refuse('A rating’s source was given without a rating.');
    }
    if (siteCounts !== undefined && siteCounts !== null) {
        refuseInvalidSiteCounts(siteCounts);
    }
}
/** Whether `changes` asks for anything at all. */
export function hasAnyChange({ keywords, rating, siteCounts }) {
    return rating !== undefined || keywords !== undefined || siteCounts !== undefined;
}
/** Checks that `written`, the tags read back from a file, holds what `changes` wrote. */
export function checkWrittenTags(written, { rating, source, keywords, siteCounts }) {
    const isRatingRight = rating === undefined ||
        (written.rating === (rating ?? undefined) &&
            written.isRatedBySite === (rating !== null && source === 'site'));
    const kept = new Set(written.keywords.map((keyword) => keyword.toLocaleLowerCase()));
    const areKeywordsRight = onceEach(keywords ?? []).every((keyword) => kept.has(keyword.toLocaleLowerCase()));
    const areSiteCountsRight = siteCounts === undefined || areSameSiteCounts(written.siteCounts, siteCounts ?? undefined);
    if (!isRatingRight || !areKeywordsRight || !areSiteCountsRight) {
        throw new TagsError('The tags didn’t read back as they were written.');
    }
}
