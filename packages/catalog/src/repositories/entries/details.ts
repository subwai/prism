import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { DETAILS_CODES, KINDS_WITH_DETAILS } from '#repositories/queries/codes';
import { atPlaceholderId, entryId, parentPath, placeOf } from '#repositories/queries/entry-ids';
import { inScope, readFrom, type Scope } from '#repositories/queries/scope';
import { isIn, matchAll } from '#repositories/queries/sql-helpers';
import type { PhotoExif } from '@prism/shared';
import { eq, gt, inArray, lte, ne, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/**
 * A photo whose details are wanted, with its file as the catalog lists it. Each value is `null`
 * where its folder's read could not look at the file.
 */
export interface UnreadPhoto {
  entry: number;
  id: string;
  size: number | null;
  modifiedMs: number | null;
  /** The file's inode, as `inodeOf` spells it, which finds the details of a removed row. */
  inode: string | null;
}

/** A photo whose details could not be read, while its file had this size and modification time. */
export interface UnreadableFile {
  id: string;
  size: number | null;
  modifiedMs: number | null;
}

/**
 * A photo or video whose details have yet to be read. Its values are literals, as SQLite reads
 * a partial index such as `entries_unread` only for a condition it can tell implies the index's.
 */
const isUnread = sql`${entries.kind} IN (${sql.raw(KINDS_WITH_DETAILS.join(', '))})
  AND ${entries.exifRead} = ${sql.raw(String(DETAILS_CODES.unread))}`;

/** A photo or video, whose details are read. */
const hasDetails = inArray(entries.kind, KINDS_WITH_DETAILS);

/**
 * A file with the size and modification time of the placeholders, which its details were read at.
 */
const isAsRead = sql`${entries.size} IS ${sql.placeholder('size')}
  AND ${entries.modifiedMs} IS ${sql.placeholder('modifiedMs')}`;

const setDetailsQuery = preparedOnce((db) =>
  db
    .update(entries)
    .set({
      approvalPercent: sql.placeholder('approvalPercent'),
      camera: sql.placeholder('camera'),
      exif: sql.placeholder('exif'),
      exifRead: DETAILS_CODES.read,
      lens: sql.placeholder('lens'),
      likeCount: sql.placeholder('likeCount'),
      rating: sql.placeholder('rating'),
      takenMs: sql.placeholder('takenMs'),
      viewCount: sql.placeholder('viewCount'),
    })
    .where(matchAll(atPlaceholderId, hasDetails, isAsRead))
    .prepare(),
);

/**
 * Stores the details of the photo at `id`, if its file still has the size and modification
 * time they were read at. Returns whether it did.
 */
export function setDetails(
  db: CatalogDatabase,
  library: number,
  photo: { id: string; size: number; modifiedMs: number; exif: PhotoExif },
): boolean {
  const { siteCounts } = photo.exif;
  const { changes } = setDetailsQuery(db).run({
    approvalPercent: siteCounts?.approvalPercent ?? null,
    camera: photo.exif.camera ?? null,
    exif: JSON.stringify(photo.exif),
    ...placeOf(photo.id),
    lens: photo.exif.lens ?? null,
    library,
    likeCount: siteCounts?.likeCount ?? null,
    modifiedMs: photo.modifiedMs,
    rating: photo.exif.rating ?? null,
    size: photo.size,
    takenMs: photo.exif.takenMs ?? null,
    viewCount: siteCounts?.viewCount ?? null,
  });
  return Number(changes) > 0;
}

const setUnreadableQuery = preparedOnce((db) =>
  db
    .update(entries)
    .set({ exifRead: DETAILS_CODES.unreadable })
    .where(matchAll(atPlaceholderId, isUnread, isAsRead))
    .prepare(),
);

/**
 * Marks the photo at `id` as tried, its details unreadable, if they are still to read and its
 * file still has the size and modification time they could not be read at, so it counts as done
 * until the file changes. Returns whether it did.
 */
export function setUnreadable(db: CatalogDatabase, library: number, file: UnreadableFile): boolean {
  const { changes } = setUnreadableQuery(db).run({
    ...placeOf(file.id),
    library,
    modifiedMs: file.modifiedMs,
    size: file.size,
  });
  return Number(changes) > 0;
}

const detailsAtQuery = preparedOnce((db) =>
  db
    .select({ exif: entries.exif })
    .from(entries)
    .where(
      matchAll(atPlaceholderId, hasDetails, eq(entries.exifRead, DETAILS_CODES.read), isAsRead),
    )
    .prepare(),
);

/**
 * The details stored of the photo at `id` in `library`, if they were read while its file had
 * this size and modification time.
 */
export function detailsAt(
  db: CatalogDatabase,
  library: number,
  photo: { id: string; size: number; modifiedMs: number },
): PhotoExif | undefined {
  const row = detailsAtQuery(db).get({
    ...placeOf(photo.id),
    library,
    modifiedMs: photo.modifiedMs,
    size: photo.size,
  });
  return row?.exif ? (JSON.parse(row.exif) as PhotoExif) : undefined;
}

/** How many photos of `scope` have yet to have their details read. */
export function countUnread(db: CatalogDatabase, library: number, scope: Scope): number {
  const row = db.get<{ count: number }>(sql`
    SELECT count(*) AS count FROM ${readFrom(scope, 'entries_unread')}
    WHERE ${inScope(library, scope)} AND ${isUnread}`);
  return row?.count ?? 0;
}

const unreadColumns = {
  entry: entries.entry,
  inode: entries.inode,
  modifiedMs: entries.modifiedMs,
  name: entries.name,
  parentId: parentPath,
  size: entries.size,
};

type UnreadRow = Omit<UnreadPhoto, 'id'> & { parentId: string; name: string };

function unreadPhoto({ parentId, name, ...row }: UnreadRow): UnreadPhoto {
  return { ...row, id: entryId(parentId, name) };
}

/** Of the entries numbered `numbers`, the photos whose details have yet to be read. */
export function unreadPhotosOf(db: CatalogDatabase, numbers: number[]): UnreadPhoto[] {
  return db
    .select(unreadColumns)
    .from(entries)
    .where(matchAll(isIn(entries.entry, numbers), isUnread))
    .all()
    .map((row) => unreadPhoto(row));
}

/**
 * Up to `limit` photos of the library whose details have yet to be read, numbered after `after`.
 */
export function unreadAfter(
  db: CatalogDatabase,
  library: number,
  after: number,
  limit: number,
): UnreadPhoto[] {
  return db
    .all<UnreadRow>(sql`
      SELECT ${entries.entry} AS entry, ${parentPath} AS parentId, ${entries.name} AS name,
        ${entries.size} AS size, ${entries.modifiedMs} AS modifiedMs, ${entries.inode} AS inode
      FROM ${entries} INDEXED BY entries_unread
      WHERE ${matchAll(eq(entries.library, library), isUnread, gt(entries.entry, after))}
      ORDER BY ${entries.entry} LIMIT ${limit}`)
    .map((row) => unreadPhoto(row));
}

/**
 * Forgets the details of the photos numbered after `after`, up to `through`, in every library,
 * and which of them could not be read, so each is read again. A range of numbers, so a forget of
 * every photo goes a batch at a time.
 */
export function forgetDetailsBetween(db: CatalogDatabase, after: number, through: number): void {
  db.update(entries)
    .set({
      approvalPercent: null,
      camera: null,
      exif: null,
      exifRead: DETAILS_CODES.unread,
      lens: null,
      likeCount: null,
      rating: null,
      takenMs: null,
      viewCount: null,
    })
    .where(
      matchAll(
        gt(entries.entry, after),
        lte(entries.entry, through),
        ne(entries.exifRead, DETAILS_CODES.unread),
      ),
    )
    .run();
}
