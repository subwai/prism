import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * The packed thumbnail store's tables. `drizzle-kit generate --config drizzle-pack.config.ts`
 * compares this with the last migration and writes the next one into `migrations/`.
 */

/**
 * Each append-only pack file on disk, by its monotonic number. `liveBytes` and `liveCount` are
 * maintained by triggers on `packed_thumbnails`, so `stats()` and compaction only read the few
 * hundred pack rows instead of scanning millions of thumbnails.
 */
export const packs = sqliteTable(
  'packs',
  {
    id: integer('id').primaryKey(),
    /** Committed length of the pack file in bytes; anything past it on disk is uncommitted. */
    byteLength: integer('byte_length').notNull(),
    /** Sum of lengths of live thumbnails currently pointing into this pack. */
    liveBytes: integer('live_bytes').notNull(),
    /** Number of live thumbnails currently pointing into this pack. */
    liveCount: integer('live_count').notNull(),
    /** 0 while this pack accepts appends, 1 once rotated or closed for compaction. */
    sealed: integer('sealed').notNull(),
  },
  (table) => [index('packs_sealed').on(table.sealed, table.id)],
);

/**
 * Where each live thumbnail's bytes sit inside its pack file. Declared `WITHOUT ROWID` in the
 * initial migration so primary-key lookups by `key` avoid a second B-tree hop.
 */
export const packedThumbnails = sqliteTable(
  'packed_thumbnails',
  {
    key: text('key').primaryKey(),
    packId: integer('pack_id').notNull(),
    offset: integer('offset').notNull(),
    length: integer('length').notNull(),
  },
  (table) => [index('packed_thumbnails_pack').on(table.packId, table.offset)],
);
