import type { DeviceRole, HostRole } from '@prism/sync';
import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
