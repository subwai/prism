import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { DETAILS_CODES, KINDS_WITH_DETAILS } from '#repositories/queries/codes';
import { matchAll } from '#repositories/queries/sql-helpers';
import type { PhotoExif } from '@prism/shared';
import { eq, inArray, sql } from 'drizzle-orm';

// The details stored of one photo or video by its number, read and set again when its sidecar has it
// show another rating or other keywords. `details.ts` stores what is read from its own file.

const isEntry = eq(entries.entry, sql.placeholder('entry'));

const detailsOfEntryQuery = preparedOnce((db) =>
  db
    .select({ exif: entries.exif })
    .from(entries)
    .where(matchAll(isEntry, inArray(entries.kind, KINDS_WITH_DETAILS)))
    .prepare(),
);

/**
 * The details stored of the entry numbered `entry`, `null` if they weren't read or couldn't be.
 * `undefined` if it is no photo or video.
 */
export function detailsOfEntry(
  db: CatalogDatabase,
  entry: number,
): { exif: PhotoExif | null } | undefined {
  const row = detailsOfEntryQuery(db).get({ entry });
  return row && { exif: row.exif === null ? null : (JSON.parse(row.exif) as PhotoExif) };
}

// A photo whose details are still to read takes only the rating, as details stored of it would look
// as if they had been read from its file.
const setRatingAndDetailsStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `UPDATE entries
    SET rating = ?1, exif = iif(exif_read = ${DETAILS_CODES.unread}, exif, ?2), change_number = ?3,
      details_only = iif(change_number = ?3 AND details_only = 0, 0, 1)
    WHERE entry = ?4
      AND NOT (rating IS ?1 AND (exif_read = ${DETAILS_CODES.unread} OR exif IS ?2))`,
  ),
);

/** Stores `exif`, and the rating in it, of the entry numbered `entry`, if they differ. */
export function setRatingAndDetails(
  db: CatalogDatabase,
  entry: number,
  exif: PhotoExif | null,
  changeNumber: number,
): void {
  setRatingAndDetailsStatement(db).run(
    exif?.rating ?? null,
    exif && JSON.stringify(exif),
    changeNumber,
    entry,
  );
}
