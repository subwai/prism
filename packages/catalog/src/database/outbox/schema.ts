import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Columns are listed in the order the tables hold them, which is the order migrations make them.
/* oxlint-disable sort-keys */

/**
 * The outbox's tables: the edits and added files this Mac made through a host connection that the
 * host's catalog doesn't hold yet. Unlike the catalog beside it, which a snapshot can replace at
 * any time, the outbox is the only copy of what it holds, so it lives in a file of its own that
 * nothing replaces or starts afresh. `drizzle-kit generate --config drizzle-outbox.config.ts`
 * writes its migrations into `migrations/`; see `docs/development.md`.
 *
 * A row stays until it is settled: the primary host has confirmed it, saying which of its
 * catalog's change numbers holds the change, and this Mac's catalog has caught up that far. Until
 * then, reads lay it over the catalog, so the edit shows; see `repositories/queries/settled.ts`.
 */

/** The device's own numbering of its notes, and its clock: one row at most. */
export const device = sqliteTable('device', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** The device the notes are from. An outbox holds one device's notes. */
  deviceId: text('device_id').notNull(),
  /** The sequence number of the device's last note; the next one takes the number after it. */
  lastSequence: integer('last_sequence').notNull(),
  /** The device's hybrid clock as its last note read it; see `@prism/sync`'s `clock/`. */
  clockWallTimeMs: integer('clock_wall_time_ms').notNull(),
  clockCounter: integer('clock_counter').notNull(),
});

/** The device's notes, each signed, as they will be sent to the primary host. */
export const notes = sqliteTable(
  'notes',
  {
    /** The device's own number for the note: 1, 2, 3… with no gaps, as the primary needs them. */
    sequence: integer('sequence').primaryKey(),
    opId: text('op_id').notNull().unique(),
    /** The note's exact JSON text, which the signature covers. */
    noteJson: text('note_json').notNull(),
    signature: text('signature').notNull(),
    signerKey: text('signer_key').notNull(),
    /**
     * The host catalog's epoch and change number that hold the note's change, as the primary said
     * when it confirmed the note; `NULL` until then.
     */
    confirmedEpoch: text('confirmed_epoch'),
    confirmedChangeNumber: integer('confirmed_change_number'),
  },
  (table) => [
    // The notes still to send, in order, however many confirmed ones wait for the catalog.
    index('notes_unconfirmed')
      .on(table.sequence)
      .where(sql`${table.confirmedChangeNumber} IS NULL`),
    // The confirmed notes, to find those the catalog has caught up with.
    index('notes_confirmed')
      .on(table.sequence)
      .where(sql`${table.confirmedChangeNumber} IS NOT NULL`),
  ],
);

/**
 * What each note changes of one entry, so a read finds a row's pending change by where the entry
 * is, without reading the notes' JSON. A Trash note has a row for each entry it planned.
 */
export const noteEntries = sqliteTable(
  'note_entries',
  {
    /** The note's `sequence`. */
    sequence: integer('sequence').notNull(),
    /** The path of the folder the entry is in, as the catalog's IDs spell it; `.` for the top. */
    folderPath: text('folder_path').notNull(),
    name: text('name').notNull(),
    /**
     * The entry's kind code in the catalog when the note was made (see `KIND_CODES`), so folders,
     * which the tree shows and whose contents a Trash note takes too, are found without a lookup;
     * `NULL` if the catalog had no such entry.
     */
    entryKind: integer('entry_kind'),
    /** What the note does to the entry: `'rating'`, `'name'` or `'trash'`. */
    kind: text('kind').notNull(),
    /** For `'rating'`: the new rating, or `NULL` to clear it. */
    rating: integer('rating'),
    /** For `'name'`: the new name, in the same folder. */
    newName: text('new_name'),
  },
  (table) => [
    primaryKey({ columns: [table.sequence, table.folderPath, table.name] }),
    // A row's pending changes, by where the entry is.
    index('note_entries_place').on(table.folderPath, table.name, table.sequence),
    // Every pending change of one kind, such as every rating, for views to lay over their orders.
    index('note_entries_kind').on(table.kind, table.sequence),
    // The folders that pending Trash notes take, with everything inside them.
    index('note_entries_trashed_folders')
      .on(table.sequence)
      .where(sql`${table.kind} = 'trash' AND ${table.entryKind} = 0`),
    // The folders that pending notes rename, which the tree shows by their new names.
    index('note_entries_renamed_folders')
      .on(table.sequence)
      .where(sql`${table.kind} = 'name' AND ${table.entryKind} = 0`),
  ],
);

/**
 * Files added on this Mac that wait to be filed by the primary host, shown at once where they will
 * go. Each has an `add-file` note too, by the same `op_id`.
 */
export const adds = sqliteTable(
  'adds',
  {
    /**
     * Numbers the add, never reused. Views hold it as the negative entry number `-add`, so it
     * never meets a catalog entry's number.
     */
    add: integer('add').primaryKey({ autoIncrement: true }),
    /** The `op_id` of the add's note. */
    opId: text('op_id').notNull().unique(),
    /** The folder it goes into, as the catalog's IDs spell it; `.` for the top. */
    folderPath: text('folder_path').notNull(),
    name: text('name').notNull(),
    /** Its kind code, as the catalog stores kinds; see `KIND_CODES`. */
    kind: integer('kind').notNull(),
    size: integer('size').notNull(),
    modifiedMs: real('modified_ms').notNull(),
    /** A hash of the whole file, naming its algorithm, as the add's note carries it. */
    contentHash: text('content_hash').notNull(),
    /** Where the file waits on this Mac until the primary host has filed it. */
    localPath: text('local_path').notNull(),
    /** As on `notes`: where the host's catalog holds the filed file; `NULL` until filed. */
    confirmedEpoch: text('confirmed_epoch'),
    confirmedChangeNumber: integer('confirmed_change_number'),
  },
  (table) => [
    // The adds into one folder, or into every folder inside one, by where they go.
    index('adds_place').on(table.folderPath, table.name),
    // The filed adds, to find those the catalog has caught up with.
    index('adds_confirmed')
      .on(table.add)
      .where(sql`${table.confirmedChangeNumber} IS NOT NULL`),
    // The adds still to upload and file, in the order they were added.
    index('adds_unconfirmed')
      .on(table.add)
      .where(sql`${table.confirmedChangeNumber} IS NULL`),
  ],
);

/**
 * This Mac's notes that the primary host set aside rather than applied, such as a rating of a
 * photo something outside Prism changed since. They are kept to show the user until they dismiss
 * them; the notes themselves leave `notes` as any other note the host has answered.
 */
export const setAsideNotes = sqliteTable('set_aside_notes', {
  opId: text('op_id').primaryKey(),
  /** The note's sequence number, which orders the list. */
  sequence: integer('sequence').notNull(),
  /** What the note did, as its edit's `kind`, such as `rate-file` or `trash`. */
  editKind: text('edit_kind').notNull(),
  /** The file or folder it edits, or for an add the folder and name it was to have. */
  path: text('path').notNull(),
  /** Why, as one of `@prism/sync`'s `SET_ASIDE_REASONS`. */
  reason: text('reason').notNull(),
  /** Why, in the host's words. */
  detail: text('detail').notNull(),
  /** When this Mac heard it was set aside. */
  setAsideMs: integer('set_aside_ms').notNull(),
});
