import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * Metadata for host-client catalog sync: one row at most, holding the catalog's random `epoch`,
 * its highest monotonic `change_number`, the oldest change number still covered by `removed_rows`,
 * its change-row `schema_version`, and a transaction-scoped flag used by client catch-up to skip
 * local folder triggers.
 */
export const catalogMeta = sqliteTable('catalog_meta', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** Random ID rotated on rebuild, restore, or rollback so clients take a fresh snapshot. */
  epoch: text('epoch').notNull(),
  /** Highest change number stamped on any synced row in this catalog. */
  changeNumber: integer('change_number').notNull().default(0),
  /**
   * Highest change number pruned from `removed_rows`. A client catching up from below this number
   * may have missed deletions and must take a fresh snapshot.
   */
  minRetainedChangeNumber: integer('min_retained_change_number').notNull().default(0),
  /** Version of the sync change-row format written by this catalog. */
  schemaVersion: integer('schema_version').notNull().default(1),
  /** 1 while a client catch-up transaction is writing host rows, so local triggers stay quiet. */
  suppressTriggers: integer('suppress_triggers').notNull().default(0),
});

/**
 * Folder ratings kept inside a standalone per-host catalog file, by library-relative path, so
 * swapping a snapshot is atomic and touches no other library or separate ratings file.
 */
export const folderRatings = sqliteTable(
  'folder_ratings',
  {
    library: integer('library').notNull(),
    /** The folder's path relative to the library root, such as `.` or `Trips/2024`. */
    path: text('path').notNull(),
    rating: integer('rating').notNull(),
    ratedMs: integer('rated_ms').notNull(),
    /** The catalog change number when this rating was added or changed. */
    changeNumber: integer('change_number').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.library, table.path] }),
    index('folder_ratings_change').on(table.library, table.changeNumber, table.path),
  ],
);

/**
 * Tombstones for synced rows removed from the catalog, kept for 90 days so offline clients can
 * catch up incrementally without taking a full snapshot.
 */
export const removedRows = sqliteTable(
  'removed_rows',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    library: integer('library').notNull(),
    /** Which synced entity was removed: `'entry'`, `'folder'`, `'entry_tag'`, `'entry_adjustment'`, `'folder_rating'`, or `'indexed_folder'`. */
    entityKind: text('entity_kind').notNull(),
    /** Key of the removed row: entry/folder number as text, `[entry, tag]` JSON, or relative path. */
    entityKey: text('entity_key').notNull(),
    /** The catalog change number when this row was removed. */
    changeNumber: integer('change_number').notNull(),
    /** When this removal happened, in milliseconds since the Unix epoch, for 90-day pruning. */
    removedAt: integer('removed_at').notNull(),
  },
  (table) => [
    index('removed_rows_change').on(table.library, table.changeNumber, table.id),
    index('removed_rows_removed_at').on(table.removedAt),
  ],
);
