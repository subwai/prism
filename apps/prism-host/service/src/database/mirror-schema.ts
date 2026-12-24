import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// The tables of a mirror: a host that keeps its own copy of the primary's library.

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/** How far this mirror has followed the primary's operation log, in one row (id 1). */
export const mirrorProgress = sqliteTable('mirror_progress', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** The last log entry applied, which the next must follow; `NULL` before the first. */
  lastSequence: integer('last_sequence'),
  lastHash: text('last_hash'),
  lastEpoch: integer('last_epoch'),
  /**
   * An owner's go-ahead for a mass change: entries up to and including this one are applied
   * without being counted for the pause.
   */
  approvedThroughSequence: integer('approved_through_sequence').notNull().default(0),
  /** When the mirror last compared itself with all the primary holds; `NULL` if it has to. */
  comparedAtMs: integer('compared_at_ms'),
  /** When the mirror last had every entry of the primary's log; `NULL` before the first time. */
  caughtUpAtMs: integer('caught_up_at_ms'),
});

/**
 * How long this host keeps the files it replaced or deleted as a mirror, in one row (id 1) once an
 * owner has chosen. It stays when the mirror becomes the primary, which still has files to delete.
 */
export const keptFilesSetting = sqliteTable('kept_files_setting', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** How many days each file is kept. */
  keptDays: integer('kept_days').notNull(),
});

/**
 * The primary this mirror copies, in one row (id 1). A mirror promoted because its primary was gone
 * keeps the row until it has told that host, should it come back.
 */
export const mirrorSource = sqliteTable('mirror_source', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** Where to reach it, `https://host:port`. */
  origin: text('origin').notNull(),
  /** Its public-key fingerprint, `sha256:<hex>`, checked on every connection. */
  hostKey: text('host_key').notNull(),
});

/**
 * How many files each recent log entry deleted, or rewrote from outside Prism, for the
 * mass-change pause: see `@prism/sync`'s `mirroring/mass-change.ts`. Entries that did neither have
 * no row, and rows older than the pause's window are dropped.
 */
export const mirrorMassChanges = sqliteTable(
  'mirror_mass_changes',
  {
    /** The log entry's sequence. */
    sequence: integer('sequence').primaryKey(),
    /** When the primary logged it, in its wall-clock milliseconds. */
    recordedAtMs: integer('recorded_at_ms').notNull(),
    deletedFiles: integer('deleted_files').notNull(),
    rewrittenFiles: integer('rewritten_files').notNull(),
  },
  (table) => [index('mirror_mass_changes_recorded_at').on(table.recordedAtMs)],
);

/**
 * The files this mirror should hold but hasn't copied yet, as they are on the primary. Applying a
 * log entry only notes the file here, and copying it comes after, so a large file never holds up
 * the moves and deletes behind it. A file that moves while it is missing moves here too.
 */
export const missingFiles = sqliteTable(
  'missing_files',
  {
    /** The file's library path, with `/` between names. */
    path: text('path').primaryKey(),
    sizeBytes: integer('size_bytes').notNull(),
    modifiedMs: real('modified_ms').notNull(),
    /** `sha256-4mib-blocks:<hex>`, or `NULL` when the primary never read the file whole. */
    contentHash: text('content_hash'),
    /** The log entry that made the file missing. The newest are copied first. */
    loggedSequence: integer('logged_sequence').notNull(),
  },
  (table) => [index('missing_files_logged').on(table.loggedSequence, table.path)],
);
