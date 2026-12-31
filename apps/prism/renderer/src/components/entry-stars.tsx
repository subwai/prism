import type { Rating } from '#data/edits/ratings';
import { StarRating } from '@prism/design-system';

/** An entry's rating as `useRating` gives it. */
export interface EntryRating {
  rating: Rating | undefined;
  choose: (stars: Rating) => void;
  /** Why the last rating did not take. */
  error?: string;
  /** The library takes no edits or the photo no rating, so the stars only show the rating. */
  readOnly?: boolean;
}

/** The stars that show and change the rating of a photo, video or folder. */
export function EntryStars({ rating }: { rating: EntryRating }) {
  return (
    <StarRating
      label={rating.readOnly ? 'Rating (read-only)' : 'Rating'}
      value={rating.rating}
      onChoose={(stars) => rating.choose(stars)}
      disabled={rating.readOnly}
      error={rating.error}
    />
  );
}
