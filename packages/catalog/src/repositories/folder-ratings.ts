import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { folderRatings } from '#database/photo-index/schema';
import { type ChangesPage, isOnPage } from '#repositories/queries/changes-page';
import { isInside } from '#repositories/queries/entry-ids';
import { excluded, isIn, matchAll } from '#repositories/queries/sql-helpers';
import type { Rating } from '@prism/shared';
import { eq, or, type SQL, sql } from 'drizzle-orm';

/** A folder rating kept in a standalone catalog, by library-relative path. */
export interface EmbeddedFolderRating {
  path: string;
  rating: Rating;
}

/** A folder rating row as synced between host and client during catch-up. */
export interface SyncFolderRatingRow {
  path: string;
  rating: Rating;
  ratedMs: number;
  changeNumber: number;
}

/** `folder` and every library-relative path inside it, as a range on `folder_ratings`. */
function atOrInside(folder: string): SQL {
  if (folder === '.') {
    return sql`1`;
  }
  return or(eq(folderRatings.path, folder), isInside(folderRatings.path, folder)) ?? sql`0`;
}

/** All folder ratings stored for `library`. */
export function folderRatingsInside(db: CatalogDatabase, library: number): EmbeddedFolderRating[] {
  return db
    .select({ path: folderRatings.path, rating: folderRatings.rating })
    .from(folderRatings)
    .where(eq(folderRatings.library, library))
    .all() as EmbeddedFolderRating[];
}

/** Folder ratings stored for `library` at `paths`, leaving out unrated folders. */
export function folderRatingsAt(
  db: CatalogDatabase,
  library: number,
  paths: string[],
): EmbeddedFolderRating[] {
  if (paths.length === 0) {
    return [];
  }
  return db
    .select({ path: folderRatings.path, rating: folderRatings.rating })
    .from(folderRatings)
    .where(matchAll(eq(folderRatings.library, library), isIn(folderRatings.path, paths)))
    .all() as EmbeddedFolderRating[];
}

/**
 * Keeps `rating` for the folder at `folderPath` in `library`, stamping `changeNumber` only if the
 * rating value was added or changed. Returns whether the row changed.
 */
export function storeFolderRating(
  db: CatalogDatabase,
  library: number,
  stored: EmbeddedFolderRating & { ratedMs: number },
  changeNumber = 0,
): boolean {
  const { changes } = db
    .insert(folderRatings)
    .values({ ...stored, changeNumber, library })
    .onConflictDoUpdate({
      set: {
        changeNumber: excluded(folderRatings.changeNumber),
        ratedMs: excluded(folderRatings.ratedMs),
        rating: excluded(folderRatings.rating),
      },
      // Leave the row untouched when the rating is unchanged so no change number is stamped.
      setWhere: sql`${folderRatings.rating} IS NOT ${excluded(folderRatings.rating)}`,
      target: [folderRatings.library, folderRatings.path],
    })
    .run();
  return Number(changes) > 0;
}

/** Forgets the rating of the folder at `folderPath` in `library`. Returns whether one existed. */
export function unstoreFolderRating(
  db: CatalogDatabase,
  library: number,
  folderPath: string,
): boolean {
  const { changes } = db
    .delete(folderRatings)
    .where(matchAll(eq(folderRatings.library, library), eq(folderRatings.path, folderPath)))
    .run();
  return Number(changes) > 0;
}

/**
 * Moves the ratings of the folder at `from`, and every folder inside it, to `to`, recording
 * tombstones for the old paths via delete and stamping `changeNumber` on the moved paths.
 * Returns whether any rating moved.
 */
export function moveFolderRatings(
  db: CatalogDatabase,
  library: number,
  from: string,
  to: string,
  changeNumber = 0,
): boolean {
  const rows = db
    .select({
      path: folderRatings.path,
      ratedMs: folderRatings.ratedMs,
      rating: folderRatings.rating,
    })
    .from(folderRatings)
    .where(matchAll(eq(folderRatings.library, library), atOrInside(from)))
    .all() as Omit<SyncFolderRatingRow, 'changeNumber'>[];
  if (rows.length === 0) {
    return false;
  }
  db.delete(folderRatings)
    .where(matchAll(eq(folderRatings.library, library), atOrInside(from)))
    .run();
  for (const row of rows) {
    const path = `${to}${row.path.slice(from.length)}`;
    replaceFolderRating(db, library, { ...row, changeNumber, path });
  }
  return true;
}

/** Deletes all embedded folder ratings belonging to `library`. */
export function deleteFolderRatingsOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(folderRatings).where(eq(folderRatings.library, library)).run();
}

/** Reads one page of the changed folder ratings of `library`, through `folder_ratings_change`. */
export function changedFolderRatingsSince(
  db: CatalogDatabase,
  library: number,
  page: ChangesPage<{ path: string }>,
): SyncFolderRatingRow[] {
  return db.all<SyncFolderRatingRow>(sql`
    SELECT ${folderRatings.path} AS path, ${folderRatings.rating} AS rating,
      ${folderRatings.ratedMs} AS ratedMs, ${folderRatings.changeNumber} AS changeNumber
    FROM ${folderRatings} INDEXED BY folder_ratings_change
    WHERE ${folderRatings.library} = ${library}
      AND ${isOnPage(folderRatings, ['path'], page)}
    ORDER BY ${folderRatings.changeNumber}, ${folderRatings.path}
    LIMIT ${page.limit}`);
}

const replaceRatingQuery = preparedOnce((db) =>
  db
    .insert(folderRatings)
    .values({
      changeNumber: sql.placeholder('changeNumber'),
      library: sql.placeholder('library'),
      path: sql.placeholder('path'),
      ratedMs: sql.placeholder('ratedMs'),
      rating: sql.placeholder('rating'),
    })
    .onConflictDoUpdate({
      set: {
        changeNumber: excluded(folderRatings.changeNumber),
        ratedMs: excluded(folderRatings.ratedMs),
        rating: excluded(folderRatings.rating),
      },
      target: [folderRatings.library, folderRatings.path],
    })
    .prepare(),
);

/** Writes a folder rating with the change number it has, in place of any kept at its path. */
export function replaceFolderRating(
  db: CatalogDatabase,
  library: number,
  row: SyncFolderRatingRow,
): void {
  replaceRatingQuery(db).run({ ...row, library });
}

const byRatingBeforeChange = matchAll(
  eq(folderRatings.library, sql.placeholder('library')),
  eq(folderRatings.path, sql.placeholder('path')),
  sql`${folderRatings.changeNumber} < ${sql.placeholder('beforeChangeNumber')}`,
);

const deleteSyncedRatingQuery = preparedOnce((db) =>
  db.delete(folderRatings).where(byRatingBeforeChange).prepare(),
);

/**
 * Deletes a folder rating during client catch-up (with triggers suppressed) if it has not been
 * re-rated at or after `tombstoneChangeNumber`.
 */
export function deleteSyncedFolderRating(
  db: CatalogDatabase,
  library: number,
  folderPath: string,
  tombstoneChangeNumber: number,
): boolean {
  const { changes } = deleteSyncedRatingQuery(db).run({
    beforeChangeNumber: tombstoneChangeNumber,
    library,
    path: folderPath,
  });
  return Number(changes) > 0;
}
