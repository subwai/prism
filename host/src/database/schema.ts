import type { DeviceRole, HostRole } from '@prism/sync';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
