import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { listNoteResultsAfter } from '#repositories/note-results';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { NewerDatabaseError } from '@prism/shared/sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const RECORD_MIGRATION = '20261216220714_primary-without-record';
const OWNER_DECISION_MIGRATION = '20261224135022_drop-owner-decision';
const PLAIN_LOG_MIGRATION = '20261224140501_plain-change-log';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-host-db-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * The role a primary host has once the migration for primaries without a record runs on a
 * database where it hasn't run yet.
 */
function roleAfterRecordMigration({ hasRecord }: { hasRecord: boolean }): string {
  const dbFile = path.join(makeTempDir(), HOST_DB_FILE_NAME);
  const db = openHostDatabase(dbFile);
  db.$client.exec(`
    DELETE FROM __drizzle_migrations WHERE name = '${RECORD_MIGRATION}';
    INSERT INTO host_identity
      (id, host_id, name, private_key_pem, certificate_pem, spki_fingerprint, role)
      VALUES (1, 'host', 'Host', 'key', 'certificate', 'sha256:fingerprint', 'primary');
  `);
  if (hasRecord) {
    db.$client.exec(`
      INSERT INTO primary_records
        (primary_number, record_text, signature, signer_key, record_hash)
        VALUES (1, '{}', 'signature', 'key', 'hash');
    `);
  }
  closeHostDatabase(db);
  const migrated = openHostDatabase(dbFile);
  try {
    const row = migrated.$client.prepare('SELECT role FROM host_identity').get() as {
      role: string;
    };
    return row.role;
  } finally {
    closeHostDatabase(migrated);
  }
}

/**
 * The operation log's head, and how many entries it has, once the migration to entries without
 * hashes ran on the database of a host with `role` that had logged `loggedEntries` changes.
 */
function logAfterPlainLogMigration(options: { loggedEntries: number; role: string }) {
  const { loggedEntries, role } = options;
  const dbFile = path.join(makeTempDir(), HOST_DB_FILE_NAME);
  const db = openHostDatabase(dbFile);
  // What the migration takes away, put back as it was.
  db.$client.exec(`
    DELETE FROM __drizzle_migrations WHERE name = '${PLAIN_LOG_MIGRATION}';
    CREATE TABLE file_contents (path text PRIMARY KEY);
    CREATE TABLE pending_operations (id integer PRIMARY KEY, ready_at_ms integer NOT NULL);
    CREATE INDEX pending_operations_ready_at ON pending_operations (ready_at_ms);
    ALTER TABLE missing_files ADD COLUMN content_hash text;
    ALTER TABLE operations ADD COLUMN entry_hash text;
    INSERT INTO host_identity
      (id, host_id, name, private_key_pem, certificate_pem, spki_fingerprint, role)
      VALUES (1, 'host', 'Host', 'key', 'certificate', 'sha256:fingerprint', '${role}');
    INSERT INTO primary_records
      (primary_number, record_text, signature, signer_key, record_hash)
      VALUES (1, '{}', 'signature', 'key', 'record-hash');
  `);
  for (let sequence = 1; sequence <= loggedEntries; sequence += 1) {
    db.$client.exec(`
      INSERT INTO operations (sequence, recorded_at_ms, size_bytes, entry_text, entry_hash)
        VALUES (${sequence}, 0, 2, '{}', 'hash-${sequence}');
      INSERT OR REPLACE INTO operation_log_head (id, last_sequence, last_hash, kept_bytes)
        VALUES (1, ${sequence}, 'hash-${sequence}', ${sequence * 2});
    `);
  }
  closeHostDatabase(db);
  const migrated = openHostDatabase(dbFile);
  try {
    return {
      entries: migrated.$client.prepare('SELECT * FROM operations').all().length,
      head: findOperationLogHead(migrated),
    };
  } finally {
    closeHostDatabase(migrated);
  }
}

describe('host database open and migrations', () => {
  it('creates host.db in WAL mode with expected tables and survives reopen', () => {
    const dir = makeTempDir();
    const dbFile = path.join(dir, HOST_DB_FILE_NAME);
    const db = openHostDatabase(dbFile);
    try {
      const mode = db.$client.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      expect(mode.journal_mode.toLowerCase()).toBe('wal');

      const tables = db.$client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as { name: string }[];
      const names = tables.map((row) => row.name);
      expect(names).toContain('host_identity');
      expect(names).toContain('paired_devices');
      expect(names).toContain('__drizzle_migrations');
    } finally {
      closeHostDatabase(db);
    }

    // Reopening an already-migrated database succeeds without reapplying migrations.
    const reopened = openHostDatabase(dbFile);
    closeHostDatabase(reopened);
  });

  it('returns a primary with no primary record to read-only, and keeps one with a record', () => {
    expect(roleAfterRecordMigration({ hasRecord: false })).toBe('read-only');
    expect(roleAfterRecordMigration({ hasRecord: true })).toBe('primary');
  });

  it('keeps the result of an edit an owner had set aside, under a reason devices can read', () => {
    const dbFile = path.join(makeTempDir(), HOST_DB_FILE_NAME);
    const db = openHostDatabase(dbFile);
    db.$client.exec(`
      DELETE FROM __drizzle_migrations WHERE name = '${OWNER_DECISION_MIGRATION}';
      ALTER TABLE notes ADD COLUMN owner_decision text;
      INSERT INTO note_results (device_id, sequence, result_json)
        VALUES ('laptop', 1, '{"outcome":{"kind":"set-aside","reason":"by-owner"}}');
    `);
    closeHostDatabase(db);

    const migrated = openHostDatabase(dbFile);
    try {
      expect(
        listNoteResultsAfter(migrated, { afterSequence: 0, deviceId: 'laptop', limit: 1 }),
      ).toEqual([{ outcome: { kind: 'set-aside', reason: 'cannot-apply' } }]);
    } finally {
      closeHostDatabase(migrated);
    }
  });

  it('drops log entries with hashes, and has a primary’s mirrors compare instead', () => {
    // Skipping a number tells a mirror that asks for the next entry that it is gone.
    expect(logAfterPlainLogMigration({ loggedEntries: 3, role: 'primary' })).toEqual({
      entries: 0,
      head: { keptBytes: 0, lastHash: 'hash-3', lastSequence: 4 },
    });
    // Changes that only waited to be logged count too.
    expect(logAfterPlainLogMigration({ loggedEntries: 0, role: 'primary' })).toEqual({
      entries: 0,
      head: { keptBytes: 0, lastHash: 'record-hash', lastSequence: 1 },
    });
  });

  it('keeps the end of the log of a host that handed the primary over, as its record names it', () => {
    expect(logAfterPlainLogMigration({ loggedEntries: 3, role: 'read-only' })).toEqual({
      entries: 0,
      head: { keptBytes: 0, lastHash: 'hash-3', lastSequence: 3 },
    });
  });

  it('refuses a database migrated by a newer Prism Host build', () => {
    const dir = makeTempDir();
    const dbFile = path.join(dir, HOST_DB_FILE_NAME);
    const db = openHostDatabase(dbFile);
    db.$client
      .prepare(
        'INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)',
      )
      .run('future-hash', Date.now(), '20990101000000_future_feature', new Date().toISOString());
    closeHostDatabase(db);

    expect(() => openHostDatabase(dbFile)).toThrow(NewerDatabaseError);
  });
});
