import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * Photos' details another connection's catalog of the same library handed over, such as a Mac's
 * of a share handed to its Prism Host, kept until this catalog's own read of the folders lists
 * each file. A file listed at the same path, with the same size and a modified time within the
 * tolerance, takes them rather than being read; one listed otherwise is read, and its row goes.
 * See `services/hand-over/`.
 */
export const handedOverFiles = sqliteTable(
  'handed_over_files',
  {
    library: integer('library').notNull(),
    /**
     * The file's ID, its path inside the library's folder. Named `path`, as `folders.path` and
     * `folder_ratings.path` name the same kind of value, and as the hand-over's page does; not
     * `entry`, which is a row's number in `entries`, and which this connection numbers its own way.
     */
    path: text('path').notNull(),
    size: integer('size').notNull(),
    modifiedMs: real('modified_ms').notNull(),
    /** The format of `exif`; see `DETAILS_FORMAT_VERSION` in `@prism/sync`. */
    detailsFormat: integer('details_format').notNull(),
    exif: text('exif').notNull(),
    /**
     * The key this connection keeps the file's handed-over thumbnail under until it is adopted,
     * when it is kept again under the key the file has here. `NULL` if none came.
     */
    thumbnailKey: text('thumbnail_key'),
  },
  (table) => [primaryKey({ columns: [table.library, table.path] })],
);

/** The hand-over each library last took, how far it got, so one cut off carries on. */
export const handOvers = sqliteTable('hand_overs', {
  library: integer('library').primaryKey(),
  /** Names the hand-over, as its sender does; a page of another starts it over. */
  handOverId: text('hand_over_id').notNull(),
  /** Where its sender carries on from, as the last page kept said. */
  resumeFrom: text('resume_from').notNull(),
  /** When its last page was kept, or `NULL` while more are to come. */
  finishedMs: integer('finished_ms'),
  /** When a page of it was last kept. Its files still waiting are dropped a while after. */
  keptMs: integer('kept_ms').notNull(),
});
