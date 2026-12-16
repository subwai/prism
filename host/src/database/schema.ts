import type { DeviceRole, HostRole } from '@prism/sync';
import {
  blob,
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
 * The host's private SSD database tables (`host.db`). `pnpm turbo db:generate -F @prism/host`
 * compares this schema with the latest migration snapshot and writes the next migration under
 * `migrations/`.
 */

/**
 * Singleton row (id = 1) holding this host's long-lived TLS identity, display name, configured
 * library root, and host role.
 */
export const hostIdentity = sqliteTable('host_identity', {
  /** Always 1 so the host holds a single identity row. */
  id: integer('id').primaryKey(),
  /** Stable random identifier for this host instance. */
  hostId: text('host_id').notNull(),
  /** Human-readable name shown to clients during discovery and in host settings. */
  name: text('name').notNull(),
  /** PEM-encoded PKCS#8 Ed25519 private key for TLS and mTLS. */
  privateKeyPem: text('private_key_pem').notNull(),
  /** PEM-encoded self-signed X.509 certificate matching `privateKeyPem`. */
  certificatePem: text('certificate_pem').notNull(),
  /** SHA-256 fingerprint (`sha256:<hex>`) of the host's DER SubjectPublicKeyInfo. */
  spkiFingerprint: text('spki_fingerprint').notNull(),
  /** Absolute path to the library folder on the host's disk, or null until an owner picks one. */
  libraryRootPath: text('library_root_path'),
  /** Identity of the configured library, or null until an owner picks a library folder. */
  libraryId: text('library_id'),
  /** Role this host serves (`read-only` in Phase 1; `primary` or `mirror` in later phases). */
  role: text('role').$type<HostRole>().notNull().default('read-only'),
  /**
   * Persistent disk volume serial or UUID recorded when a read-only host sets its library root,
   * used for the "missing is not empty" guard without writing into the photo library folder.
   */
  libraryVolumeId: text('library_volume_id'),
  /** Unsigned decimal file ID (inode or NTFS/ReFS file ID) of the configured library root folder. */
  libraryRootFileId: text('library_root_file_id'),
});

/**
 * Devices that have completed PAKE pairing with this host. Authorization checks the peer's TLS
 * public-key fingerprint against this table on every request so revocations take effect at once.
 */
export const pairedDevices = sqliteTable('paired_devices', {
  /** Stable client-chosen identifier for the paired device. */
  deviceId: text('device_id').primaryKey(),
  /** Human-readable device name shown in the owner's paired-devices list. */
  name: text('name').notNull(),
  /** Unique pinned SPKI public-key fingerprint (`sha256:<hex>`) of the device's TLS key. */
  publicKeyFingerprint: text('public_key_fingerprint').notNull().unique(),
  /** Access level granted to this device (`owner`, `member`, or `viewer`). */
  role: text('role').$type<DeviceRole>().notNull(),
  /** Unix timestamp (ms) when pairing completed. */
  pairedAtMs: integer('paired_at_ms').notNull(),
  /** Unix timestamp (ms) of the device's most recent authenticated request, if any. */
  lastSeenAtMs: integer('last_seen_at_ms'),
  /** Unix timestamp (ms) when an owner revoked this device, or null while active. */
  revokedAtMs: integer('revoked_at_ms'),
});

/**
 * The content hash of each library file Prism Host has read whole to check an upload for a
 * duplicate, so it reads a file whole at most once while the file is unchanged. A row counts only
 * while its file still has the size and modified time it was hashed at; a change replaces it.
 */
export const fileHashes = sqliteTable('file_hashes', {
  /** The file's ID on the library's disk, as exact decimal digits (inode, or NTFS/ReFS ID). */
  fileId: text('file_id').primaryKey(),
  /** The file's size in bytes when it was hashed. */
  sizeBytes: integer('size_bytes').notNull(),
  /** The file's modified time when it was hashed, in milliseconds as the disk reports it. */
  modifiedMs: real('modified_ms').notNull(),
  /** The hash of the whole file, naming its algorithm, as `sha256:<hex>`. */
  contentHash: text('content_hash').notNull(),
});

/**
 * Uploads the filer has started moving into the library but not yet written into its catalog.
 * A row is written just before the move and deleted once the catalog holds the file, so one a
 * crash leaves behind is finished before the next filing: otherwise that file, missing from the
 * catalog, would be missed by the duplicate check and filed a second time.
 */
export const unfinishedFilings = sqliteTable('unfinished_filings', {
  /** The upload's file ID on the library's disk, which the move keeps. */
  fileId: text('file_id').primaryKey(),
  /** The entry ID of the folder it is moved into, `.` for the library's own. */
  folderPath: text('folder_path').notNull(),
});

/**
 * Notes devices sent that the host hasn't applied yet, as they arrived: each note's exact text and
 * signature. A note is committed here before the device is told it was kept, and deleted in the
 * same transaction that records its result, so the table holds only notes still to apply.
 */
export const notes = sqliteTable(
  'notes',
  {
    /** The note's random ID, so a note sent twice is kept once. */
    opId: text('op_id').primaryKey(),
    deviceId: text('device_id').notNull(),
    /** The device's own number for the note: 1, 2, 3… with no gaps. */
    sequence: integer('sequence').notNull(),
    /** The note's exact JSON text, which the signature covers. */
    noteJson: text('note_json').notNull(),
    signature: text('signature').notNull(),
    signerKey: text('signer_key').notNull(),
    receivedAtMs: integer('received_at_ms').notNull(),
    /** What an owner said of a note that waits for one: `apply` or `set-aside`; `NULL` until then. */
    ownerDecision: text('owner_decision').$type<'apply' | 'set-aside'>(),
    /**
     * Set, and committed, just before the host starts writing the note's change into the library,
     * so after a crash it knows the change may be in the library already.
     */
    applyStarted: integer('apply_started', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    // A device's next note by its number; also refuses a second note with the same number.
    uniqueIndex('notes_device_sequence').on(table.deviceId, table.sequence),
  ],
);

/** Each device's highest applied note number, so its next note is the one after it. */
export const noteDevices = sqliteTable('note_devices', {
  deviceId: text('device_id').primaryKey(),
  lastAppliedSequence: integer('last_applied_sequence').notNull(),
});

/**
 * The clock of the last note applied to each edited value: a file's rating, a folder's rating, one
 * keyword of a file, or a name. The merge rules compare a new note's clock with it, so a late note
 * never undoes a later one. With `note_devices` and `edited_files` it is what is kept of notes
 * once they are applied, so it grows with what was ever edited, not with the edits.
 */
export const lastEdits = sqliteTable(
  'last_edits',
  {
    /** The library path of the file or folder edited, with `/` between names. */
    path: text('path').notNull(),
    /** Which of its values: `rating`, `name`, or `keyword:` and the keyword in lower case. */
    value: text('value').notNull(),
    clockWallTimeMs: integer('clock_wall_time_ms').notNull(),
    clockCounter: integer('clock_counter').notNull(),
    deviceId: text('device_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.path, table.value] })],
);

/**
 * How the last applied note left each file it wrote: its size and modified time. A note made
 * before that write then counts as changed by Prism, and merges by clock, rather than as changed
 * outside Prism, which would set it aside.
 */
export const editedFiles = sqliteTable('edited_files', {
  /** The file's library path, with `/` between names. */
  path: text('path').primaryKey(),
  /** The op ID of the note that wrote it last. */
  opId: text('op_id').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  modifiedMs: real('modified_ms').notNull(),
});

/**
 * What became of each applied note, until its device has it. A device asking for the results
 * after a sequence number says it has those up to it, which are then deleted.
 */
export const noteResults = sqliteTable(
  'note_results',
  {
    deviceId: text('device_id').notNull(),
    sequence: integer('sequence').notNull(),
    /** The result as the host API sends it; see `@prism/sync`'s `NoteResult`. */
    resultJson: text('result_json').notNull(),
  },
  (table) => [primaryKey({ columns: [table.deviceId, table.sequence] })],
);

/**
 * Whether the host has stopped writing into its library: one row while it has, none while it
 * writes. It stops on its own when it sees a photo rewritten whole in place, and only an owner
 * starts it again.
 */
export const writingPause = sqliteTable('writing_pause', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  /** The photo seen rewritten, as a library path. */
  path: text('path').notNull(),
  sinceMs: integer('since_ms').notNull(),
});

/**
 * The library's primary-number records this host knows, each as its owner signed it: which host
 * is the primary, by number. The newest says whether this host writes, and the primary number and
 * epoch its operation log stamps on each entry. They are a few hundred bytes each, one per switch.
 */
export const primaryRecords = sqliteTable('primary_records', {
  primaryNumber: integer('primary_number').primaryKey(),
  /** The record's exact JSON text, which the signature covers. */
  recordText: text('record_text').notNull(),
  signature: text('signature').notNull(),
  signerKey: text('signer_key').notNull(),
  /** `sha256:<hex>` of the record text, which the next record names. */
  recordHash: text('record_hash').notNull(),
});

/**
 * The primary's operation log: every change it made to its library's files, in order, for
 * mirrors to pull. Trimmed from the oldest once every mirror has the entries, and kept to 90 days
 * and 1 GB whatever the mirrors have.
 */
export const operations = sqliteTable('operations', {
  /** The entry's place in the log: 1, 2, 3… with no gaps. */
  sequence: integer('sequence').primaryKey(),
  /** When the primary logged it, in its wall-clock milliseconds, for trimming by age. */
  recordedAtMs: integer('recorded_at_ms').notNull(),
  /**
   * The entry text's length in UTF-8 bytes, for trimming by size. It comes before the text, so
   * trimming reads it without reading the text.
   */
  sizeBytes: integer('size_bytes').notNull(),
  /** The entry's exact JSON text, which its hash and the next entry's link cover. */
  entryText: text('entry_text').notNull(),
  /** `sha256:<hex>` of the entry text. */
  entryHash: text('entry_hash').notNull(),
});

/**
 * The newest entry of the operation log and the log's size, in one row (id 1), so the next entry
 * links to the last even once every entry has been trimmed, and the size cap needs no count.
 */
export const operationLogHead = sqliteTable('operation_log_head', {
  /** Always 1, so the table holds one row at most. */
  id: integer('id').primaryKey(),
  lastSequence: integer('last_sequence').notNull(),
  lastHash: text('last_hash').notNull(),
  /** The length of every entry text still kept, added up, in UTF-8 bytes. */
  keptBytes: integer('kept_bytes').notNull(),
});

/**
 * Changes made to the library that are still to be logged, oldest first. A note's changes are
 * written here in the transaction that records its result, so none is lost to a crash, and the
 * logger turns each into an entry once it has hashed the files.
 */
export const pendingOperations = sqliteTable('pending_operations', {
  /** The order the changes were made in, which the log keeps. */
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** The change, as `operations/pending-change.ts` writes it. */
  changeJson: text('change_json').notNull(),
  /** When the change may be logged: at once for Prism's own, after a quiet time for others. */
  readyAtMs: integer('ready_at_ms').notNull(),
});

/**
 * How far each mirror has pulled the operation log. Asking for the entries after a sequence says
 * the mirror has applied those up to it, so the log may trim them once every mirror has.
 */
export const mirrorConfirmations = sqliteTable('mirror_confirmations', {
  /** The mirror, by its paired device ID. */
  deviceId: text('device_id').primaryKey(),
  confirmedSequence: integer('confirmed_sequence').notNull(),
  confirmedAtMs: integer('confirmed_at_ms').notNull(),
});

/**
 * Each file's content hash as the primary last read it whole, with its 4 MiB block hashes for a
 * file over 16 MiB, so a file is read whole once while it is unchanged, and a later change of a
 * large file shows which blocks differ. A row counts only while its file still has the size and
 * modified time it was read at.
 */
export const fileContents = sqliteTable('file_contents', {
  /** The file's library path, with `/` between names. */
  path: text('path').primaryKey(),
  sizeBytes: integer('size_bytes').notNull(),
  modifiedMs: real('modified_ms').notNull(),
  /** `sha256-4mib-blocks:<hex>`; see `@prism/sync`'s `blocks/`. */
  contentHash: text('content_hash').notNull(),
  /** The block-hash table in its binary form, for files over 16 MiB; `NULL` for smaller ones. */
  blockTable: blob('block_table', { mode: 'buffer' }),
});
