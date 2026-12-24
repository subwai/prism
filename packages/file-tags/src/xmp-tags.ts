import { readXmpSiteCounts, withXmpSiteCounts } from '#site-counts';
import { starsFrom } from '#stars';
import { type FileTags, onceEach, percentFor, type TagChanges } from '#tags';
import {
  RATING,
  RATING_PERCENT,
  readSubjects,
  readValue,
  withSubjects,
  withValue,
} from '#xmp-packet';

// A file's tags as an XMP packet keeps them, which is the same in every kind of file that has one.

/** The tags `packet` keeps, or none if there is no packet. */
export function readXmpTags(packet: string | null): FileTags {
  if (packet === null) {
    return { isRatedBySite: false, keywords: [] };
  }
  const rating = starsFrom(readValue(packet, RATING));
  const siteCounts = readXmpSiteCounts(packet);
  return {
    isRatedBySite: readValue(packet, RATING_PERCENT) !== undefined,
    keywords: onceEach(readSubjects(packet)),
    ...(rating === undefined ? {} : { rating }),
    ...(siteCounts === undefined ? {} : { siteCounts }),
  };
}

/** Whether `packet` keeps any of the tags this package writes. */
export function holdsXmpTags(packet: string): boolean {
  const { isRatedBySite, keywords, rating, siteCounts } = readXmpTags(packet);
  return isRatedBySite || keywords.length > 0 || rating !== undefined || siteCounts !== undefined;
}

/** `packet` with `rating` set, and marked as a site's or not; `undefined` leaves it as it is. */
export function withXmpRating(packet: string, { rating, source }: TagChanges): string {
  if (rating === undefined) {
    return packet;
  }
  const percent = percentFor(rating);
  const rated = withValue(packet, RATING, rating);
  return withValue(rated, RATING_PERCENT, source === 'site' ? (percent ?? null) : null);
}

/** `packet` with every change of `changes` made, and the rest of it as it was. */
export function withXmpTags(packet: string, changes: TagChanges): string {
  const { keywords, siteCounts } = changes;
  const rated = withXmpRating(packet, changes);
  const counted = siteCounts === undefined ? rated : withXmpSiteCounts(rated, siteCounts);
  return keywords === undefined ? counted : withSubjects(counted, onceEach(keywords));
}
