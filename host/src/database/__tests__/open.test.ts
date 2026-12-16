import { NewerHostDatabaseError } from '#database/migrate';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const RECORD_MIGRATION = '20261216220714_primary-without-record';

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

    expect(() => openHostDatabase(dbFile)).toThrow(NewerHostDatabaseError);
  });
});
