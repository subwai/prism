import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * The catalog: every entry of every library, so views are queries. `entry` never repeats, so an
 * order a view holds never names another entry by mistake. `grp` is 0 for folders, so they
 * come first in every sort index. An entry is kept by its folder's number in `folders` and its
 * name, rather than by its path, which `folders` keeps once for each folder: its ID is its
 * folder's path and its name, joined; see `entryId`.
 */
export const entries = sqliteTable(
  'entries',
  {
    entry: integer('entry').primaryKey({ autoIncrement: true }),
    library: integer('library').notNull(),
    /** The `folder` of the folder the entry is in. */
    parent: integer('parent').notNull(),
    name: text('name').notNull(),
    /** Sorts as people read names; see `nameKey`. */
    nameKey: text('name_key').notNull(),
    /** What a search matches. */
    nameFold: text('name_fold').notNull(),
    /** 0 folder, 1 photo, 2 video, 3 any other file. */
    kind: integer('kind').notNull(),
    grp: integer('grp').notNull(),
    size: integer('size'),
    createdMs: real('created_ms'),
    modifiedMs: real('modified_ms'),
    accessedMs: real('accessed_ms'),
    /**
     * 1 once the photo's or video's details were read, while it had this size and time, and 2 if
     * they could not be read from it then; see `DETAILS_CODES`.
     */
    exifRead: integer('exif_read').notNull().default(0),
    takenMs: real('taken_ms'),
    camera: text('camera'),
    lens: text('lens'),
    exif: text('exif'),
    /** A photo's or video's rating, read from its file with its details; see `keepsRatingInFile`. */
    rating: integer('rating'),
    /**
     * The file's inode, which names its thumbnail, `'0'` where the disk reports none; `NULL`
     * until the folder is read by a build that keeps it. Text, as a share's can pass what an
     * integer read back holds exactly.
     */
    inode: text('inode'),
    /**
     * A folder's tile, kept by the writer as what is inside changes; see
     * `repositories/entries/folder-summaries.ts`. `NULL` on every row until the writer works it
     * out, as on rows a build before them wrote, where `[]` and 0 say the folder has none.
     */
    hasEntries: integer('has_entries'),
    hasSubfolders: integer('has_subfolders'),
    /**
     * The numbers of up to four entries to show as the folder's cover, as JSON: its own photos
     * and videos, or those of the first folder inside it with any. Numbers rather than copies,
     * so a cover is read as its file is now, with its rating.
     */
    covers: text('covers'),
    /**
     * What the site a photo or video was saved from counted of it, read from its file with its
     * details, for sorting and filtering by them. `NULL` where the file gives none; the details'
     * JSON in `exif` keeps them too, with when they were counted.
     */
    likeCount: integer('like_count'),
    viewCount: integer('view_count'),
    /** The share of votes that were likes, from 0 to 100. */
    approvalPercent: real('approval_percent'),
    /** The catalog change number when this row was last added or changed. */
    changeNumber: integer('change_number').notNull().default(0),
    /**
     * 1 if the last change stamped on this row updated only photo details (such as EXIF, tags or
     * site counts), 0 if its file or folder tile changed.
     */
    detailsOnly: integer('details_only').notNull().default(0),
    /** Short SHA-256 hex digest of active Lightroom visual adjustments; `NULL` when unedited. */
    adjustmentsHash: text('adjustments_hash'),
  },
  (table) => [
    uniqueIndex('entries_name').on(table.parent, table.name),
    // A folder's entries in the order its contents show them, and every folder's, folder by
    // folder, in the order the sort by name reads them; see `byName`.
    index('entries_parent').on(table.parent, table.grp, table.nameKey, table.kind),
    index('entries_taken').on(
      table.library,
      table.grp,
      sql`coalesce(${table.takenMs}, ${table.modifiedMs})`,
      table.nameKey,
      table.kind,
    ),
    index('entries_kind').on(table.library, table.kind),
    // The files of each size, so Prism Host finds the few files an upload may duplicate without
    // reading any other: nearly every size is held by no file or one.
    index('entries_size')
      .on(table.library, table.size)
      .where(sql`${table.kind} <> 0`),
    // The photos and videos whose details are still to read; see `KINDS_WITH_DETAILS`.
    index('entries_unread')
      .on(table.library, table.entry)
      .where(sql`${table.kind} IN (1, 2) AND ${table.exifRead} = 0`),
    // The few photos and videos whose details could not be read, which the details row counts.
    index('entries_unreadable')
      .on(table.library)
      .where(sql`${table.kind} IN (1, 2) AND ${table.exifRead} = 2`),
    index('entries_camera')
      .on(table.library, table.camera)
      .where(sql`${table.camera} IS NOT NULL`),
    index('entries_lens')
      .on(table.library, table.lens)
      .where(sql`${table.lens} IS NOT NULL`),
    index('entries_rating')
      .on(table.library, table.rating)
      .where(sql`${table.rating} IS NOT NULL`),
    // What a site counted of each photo or video that has the count, for sorting and filtering
    // by it. Only the count and the entry's number, which SQLite keeps in every index, as a
    // library may hold millions of files with counts: a sort takes the rest from the order by
    // name. Likes per view is likes ÷ views, which only files with views have; see
    // `repositories/entries/site-counts.ts`.
    index('entries_like_count')
      .on(table.library, table.likeCount)
      .where(sql`${table.likeCount} IS NOT NULL`),
    index('entries_view_count')
      .on(table.library, table.viewCount)
      .where(sql`${table.viewCount} IS NOT NULL`),
    index('entries_approval_percent')
      .on(table.library, table.approvalPercent)
      .where(sql`${table.approvalPercent} IS NOT NULL`),
    index('entries_likes_per_view')
      .on(table.library, sql`${table.likeCount} * 1.0 / ${table.viewCount}`)
      .where(sql`${table.likeCount} IS NOT NULL AND ${table.viewCount} > 0`),
    // The folders with covers, which the folder holding them can show as its own, by name, so the
    // writer finds the first of them without reading the rest.
    index('entries_folders_with_covers')
      .on(table.parent, table.nameKey)
      .where(sql`${table.kind} = 0 AND ${table.covers} IS NOT NULL AND ${table.covers} <> '[]'`),
    // Entries that changed after a client's last catch-up, paged in order of change number.
    index('entries_change').on(table.library, table.changeNumber, table.entry),
    // Structural (non-details-only) entry changes, so counting them reads only this covering
    // partial index without looking up the main table for details-only updates.
    index('entries_structural_change')
      .on(table.library, table.changeNumber)
      .where(sql`${table.detailsOnly} = 0`),
  ],
);
