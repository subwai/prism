import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * The photo index's tables. `drizzle-kit generate` compares this with the last migration and
 * writes the next one into `migrations/`; see `docs/development.md`. Column names are spelled
 * out, as they are what the SQL in `repositories/` uses.
 */

/**
 * The details of photos whose rows went, as a file moved or renamed where the app did not see
 * it, or put in Trash, by the file's inode, size and modification time, so a row listing the
 * same file again takes them back rather than reading it. A trigger on `entries` fills it; see
 * the removed-details migrations. Photos' details otherwise live only on their rows.
 */
export const removedDetails = sqliteTable(
  'removed_details',
  {
    /** The file's inode, which a rename keeps, without the device, which a remount changes. */
    inode: text('inode').notNull(),
    size: integer('size').notNull(),
    modifiedMs: real('modified_ms').notNull(),
    exif: text('exif').notNull(),
    removedMs: integer('removed_ms').notNull(),
  },
  (table) => [primaryKey({ columns: [table.inode, table.size, table.modifiedMs] })],
);

/** Each library the catalog holds, by the canonical path of the folder opened. */
export const libraries = sqliteTable('libraries', {
  library: integer('library').primaryKey(),
  root: text('root').notNull().unique(),
  usedMs: integer('used_ms').notNull(),
  /**
   * The tile of the library's own folder, which no folder holds, so it has no row in `entries`:
   * kept here as `entries` keeps every other folder's, and `NULL` until the writer works it out.
   */
  hasEntries: integer('has_entries'),
  hasSubfolders: integer('has_subfolders'),
  covers: text('covers'),
  /**
   * When the last walk that read every folder of the library in full got to the end, which each
   * launch's check does about once a week; `NULL` until one has.
   */
  fullReadMs: integer('full_read_ms'),
  /**
   * When the full read under way began, until it gets to the end; `NULL` if none is. One the
   * library closed during is taken up again from here by the next launch's check.
   */
  fullReadStartedMs: integer('full_read_started_ms'),
  /** The catalog change number when the library's root tile last changed. */
  changeNumber: integer('change_number').notNull().default(0),
});

/**
 * Each folder's path, once, for the entries in it, which `entries` keeps by its number: every
 * folder of `entries`, whose row `entry` is, and the library's own folder, `.`, and any other an
 * entry is in, with no row of their own. Triggers keep it as `entries` changes, from the folder's
 * parent's row, so a folder's path is its parent's and its name; see the folders' migration.
 */
export const folders = sqliteTable(
  'folders',
  {
    folder: integer('folder').primaryKey(),
    library: integer('library').notNull(),
    /** The folder's ID, its path inside the library's folder. */
    path: text('path').notNull(),
    /** Sorts the folder's entries by the folder they are in, as `parentKey` makes it. */
    key: text('key').notNull(),
    /** The folder's own row in `entries`, if it has one. */
    entry: integer('entry'),
    /** The catalog change number when this folder row was last added or changed. */
    changeNumber: integer('change_number').notNull().default(0),
  },
  (table) => [
    uniqueIndex('folders_path').on(table.library, table.path),
    index('folders_key').on(table.library, table.key),
    index('folders_entry').on(table.entry),
    index('folders_change').on(table.library, table.changeNumber, table.folder),
  ],
);

/** Photos' tags, a row each, so counting and filtering by them are lookups. */
export const entryTags = sqliteTable(
  'entry_tags',
  {
    library: integer('library').notNull(),
    tag: text('tag').notNull(),
    entry: integer('entry').notNull(),
    /** The catalog change number when this tag was added. */
    changeNumber: integer('change_number').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.library, table.tag, table.entry] }),
    index('entry_tags_entry').on(table.entry),
    index('entry_tags_change').on(table.library, table.changeNumber, table.entry, table.tag),
  ],
);

/**
 * Lightroom visual adjustments per photo, 1:0..1 with `entries`. Unedited photos with no `.xmp`
 * sidecar have no row here. Holds sidecar file stats, background read state, and canonical
 * `PhotoAdjustments` JSON for the worker, Prism Host, and Info panel.
 */
export const entryAdjustments = sqliteTable(
  'entry_adjustments',
  {
    entry: integer('entry').primaryKey(),
    library: integer('library').notNull(),
    /** Where adjustments came from: `'sidecar'`, `'embedded'`, or `'none'`. */
    source: text('source').notNull(),
    /** Exact filename of the companion `.xmp` sidecar on disk, e.g. `'IMG_0001.xmp'`. */
    sidecarName: text('sidecar_name'),
    sidecarSize: integer('sidecar_size'),
    sidecarModifiedMs: real('sidecar_modified_ms'),
    sidecarInode: text('sidecar_inode'),
    /** 0 unread, 1 read, 2 unreadable; see `DETAILS_CODES`. */
    readState: integer('read_state').notNull().default(0),
    adjustmentsHash: text('adjustments_hash'),
    adjustmentsJson: text('adjustments_json'),
    /** 1 if the XMP contains adjustments Prism cannot reproduce (such as AI masks), 0 otherwise. */
    hasUnsupported: integer('has_unsupported').notNull().default(0),
    /** The catalog change number when this adjustments row was last added or changed. */
    changeNumber: integer('change_number').notNull().default(0),
  },
  (table) => [
    index('entry_adjustments_unread')
      .on(table.library, table.entry)
      .where(sql`${table.readState} = 0`),
    index('entry_adjustments_change').on(table.library, table.changeNumber, table.entry),
  ],
);

/** Folders the indexer read to the end, whose rows are all they hold. */
export const indexedFolders = sqliteTable(
  'indexed_folders',
  {
    library: integer('library').notNull(),
    directoryId: text('directory_id').notNull(),
    /**
     * The folder's own times and inode as its last read found them, set only by a read with
     * nothing failing; see `FolderTimes`. `NULL` if no such read was, or the last one failed.
     */
    modifiedMs: real('modified_ms'),
    changedMs: real('changed_ms'),
    inode: text('inode'),
    /**
     * When the last read of the folder to the end with nothing failing began, so a full read
     * taken up again after the library closed leaves those read since it began; `NULL` if none
     * was.
     */
    readMs: integer('read_ms'),
    /** The catalog change number when this folder was first marked read or moved. */
    changeNumber: integer('change_number').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.library, table.directoryId] }),
    index('indexed_folders_change').on(table.library, table.changeNumber, table.directoryId),
  ],
);

/**
 * Each library's tree listing, stored ready-made as text so the tree shows at once however large
 * the library is; see `tree/tree-listing.ts`. A write that changes what the tree shows deletes
 * it, and the writer builds it again once writes go quiet. `format` names the shape of the text,
 * because another build of Prism that shares the catalog may write a different shape.
 */
export const treeListings = sqliteTable('tree_listings', {
  library: integer('library').primaryKey(),
  format: integer('format').notNull(),
  body: text('body').notNull(),
});

/**
 * How far forgetting every photo's details has got, while one is under way: one row at most,
 * and none once it is done. The forget goes through the entries by number, a batch at a time, so
 * a forget the app quit during is carried on from here at the next launch.
 */
export const forgetProgress = sqliteTable('forget_progress', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** The last entry number whose details were forgotten. */
  doneThrough: integer('done_through').notNull(),
});

export { entries } from './entries-schema.js';
export { handedOverFiles, handOvers } from './hand-over-schema.js';
export { catalogMeta, folderRatings, removedRows } from './sync-schema.js';
