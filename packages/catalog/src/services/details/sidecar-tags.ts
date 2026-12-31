import type { CatalogDatabase } from '#database/catalog-database';
import { detailsOfEntry, setRatingAndDetails } from '#repositories/entries/rating-and-details';
import { type SidecarTags, sidecarTagsOf } from '#repositories/entry-sidecar-tags';
import { setTags } from '#repositories/entry-tags';
import { isRaw, nameOf, type PhotoExif } from '@prism/shared';

// A photo's rating and keywords can be in its own file, in its `.xmp` sidecar, or in both, and the
// two are read at different times. The entry shows them joined. What the file itself says is kept in
// its details beside them, as `inFile`, so when the sidecar changes or goes, the photo's file, which
// may be on a slow share, isn't read again.

/**
 * `details` with the rating and keywords the photo `name` shows, given what its `sidecar` says.
 * - Of a RAW photo the sidecar's count, as apps write there rather than into the RAW file.
 * - Of any other photo the file's own count, as that is where Prism and other apps write them.
 * Either way, the other fills in what the first doesn't say.
 */
export function withSidecarTags(
  details: PhotoExif,
  { name, sidecar }: { name: string; sidecar: SidecarTags | null },
): PhotoExif {
  const own = detailsInFile(details);
  if (!sidecar) {
    return own;
  }
  const { rating: ownRating, tags: ownTags, ...rest } = own;
  const isSidecarFirst = isRaw(name);
  const rating = isSidecarFirst ? (sidecar.rating ?? ownRating) : (ownRating ?? sidecar.rating);
  const tags = isSidecarFirst ? (sidecar.keywords ?? ownTags) : (ownTags ?? sidecar.keywords);
  if (rating === ownRating && tags === ownTags) {
    return own;
  }
  return {
    ...rest,
    ...ratingAndTags(rating, tags),
    inFile: ratingAndTags(ownRating, ownTags),
  };
}

/** The details as the photo's own file has them, without what a sidecar said. */
function detailsInFile({ inFile, ...shown }: PhotoExif): PhotoExif {
  if (!inFile) {
    return shown;
  }
  const { rating: _rating, tags: _tags, ...rest } = shown;
  return { ...rest, ...inFile };
}

function ratingAndTags(
  rating: PhotoExif['rating'],
  tags: PhotoExif['tags'],
): Pick<PhotoExif, 'rating' | 'tags'> {
  return { ...(rating === undefined ? {} : { rating }), ...(tags === undefined ? {} : { tags }) };
}

/** Has a photo show the rating and keywords its sidecar gives now, after the sidecar changed. */
export function refreshSidecarTags(
  db: CatalogDatabase,
  library: number,
  { entry, id }: { entry: number; id: string },
  changeNumber: number,
): void {
  const stored = detailsOfEntry(db, entry);
  if (!stored) {
    return;
  }
  const details = withSidecarTags(stored.exif ?? {}, {
    name: nameOf(id),
    sidecar: sidecarTagsOf(db, entry),
  });
  const isEmpty = stored.exif === null && Object.keys(details).length === 0;
  setRatingAndDetails(db, entry, isEmpty ? null : details, changeNumber);
  setTags(db, library, entry, details.tags ?? [], changeNumber);
}
