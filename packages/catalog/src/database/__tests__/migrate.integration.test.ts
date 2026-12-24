import {
  beforeFolders,
  FOLDERS,
  libraryIds,
  MIGRATION_TESTS_TIMEOUT_MS,
  MIGRATIONS,
  pages,
  writeBeforeFolders,
} from '#__tests__/before-folders';
import { catalogDatabase } from '#database/catalog-database';
import { migrateIndex } from '#database/migrate';
import { openIndexToWrite, prepareIndex } from '#database/photo-index/open';
import { catalogEntriesAt } from '#repositories/entries/entries';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { expect, onTestFinished, test, vi } from 'vitest';

vi.setConfig({ testTimeout: MIGRATION_TESTS_TIMEOUT_MS });

/** The migrations from the folders' migration on, which an index before it then applies. */
const SINCE_FOLDERS = MIGRATIONS.map(({ name }) => name).filter((name) => name >= FOLDERS);

async function indexFile() {
  const directory = await mkdtemp(path.join(tmpdir(), 'index-migrations-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return path.join(directory, 'photo-index.db');
}

function migrationsOf(database: DatabaseSync) {
  const rows = database.prepare('SELECT name FROM __drizzle_migrations ORDER BY id').all();
  return rows.map((row) => String(row.name));
}

test('an index upgraded by a migration that frees much of it is vacuumed, and only then', async () => {
  const file = await indexFile();
  const before = beforeFolders(file);
  before.prepare('INSERT INTO libraries (root, used_ms) VALUES (?, 0)').run('/library');
  writeBeforeFolders(before, 1, libraryIds());
  before.close();
  const measuring = new DatabaseSync(file);
  const sizeBefore = pages(measuring);
  measuring.close();

  const database = new DatabaseSync(file);
  onTestFinished(() => database.close());
  const exec = vi.spyOn(database, 'exec');
  migrateIndex(database);
  expect(exec).toHaveBeenCalledWith('VACUUM');
  expect(database.prepare('PRAGMA freelist_count').get()?.freelist_count).toBe(0);
  expect(pages(database)).toBeLessThan(sizeBefore);

  // Opened again up to date, or new, it is not.
  exec.mockClear();
  migrateIndex(database);
  const fresh = new DatabaseSync(':memory:');
  onTestFinished(() => fresh.close());
  const freshExec = vi.spyOn(fresh, 'exec');
  migrateIndex(fresh);
  expect([...exec.mock.calls, ...freshExec.mock.calls]).not.toContainEqual(['VACUUM']);
});

test('an index another worker is upgrading and vacuuming is waited for and kept, not upgraded twice', async () => {
  const file = await indexFile();
  const old = beforeFolders(file);
  old.prepare('INSERT INTO libraries (root, used_ms) VALUES (?, 0)').run('/library');
  const ids = libraryIds();
  writeBeforeFolders(old, 1, ids);
  old.close();
  const before = await stat(file);
  // Another open library's photo worker, upgrading the index for longer than a connection waits for
  // a lock, then vacuuming it, as `migrateIndex` does.
  const other = new Worker(
    `const { DatabaseSync } = require('node:sqlite');
    const { parentPort, workerData } = require('node:worker_threads');
    const database = new DatabaseSync(workerData.file, { timeout: 60000 });
    database.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    for (const { name, sql } of workerData.migrations) {
      database.exec(sql.split('--> statement-breakpoint').join('\\n'));
      database.prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
        .run('', Date.now(), name);
    }
    database.exec('COMMIT');
    database.exec('VACUUM');
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    database.close();
    parentPort.postMessage('vacuumed');`,
    {
      eval: true,
      workerData: {
        file,
        migrations: MIGRATIONS.filter(({ name }) => SINCE_FOLDERS.includes(name)),
      },
    },
  );
  onTestFinished(async () => {
    await other.terminate();
  });
  await once(other, 'message');
  const vacuumed = once(other, 'message');

  const upgrading = vi.fn();
  // Normal busy timeout is 50 ms while the worker holds the lock for 200 ms, proving migration
  // raises busy_timeout and waits rather than failing with SQLITE_BUSY.
  expect(prepareIndex(file, { busyTimeoutMs: 50, onUpgrading: upgrading })).toBe(file);
  expect(upgrading).toHaveBeenCalledOnce();
  await vacuumed;
  expect((await stat(file)).ino).toBe(before.ino);
  const database = openIndexToWrite(file);
  onTestFinished(() => database.close());
  const migrations = migrationsOf(database);
  expect(migrations.filter((name) => name >= FOLDERS)).toEqual(SINCE_FOLDERS);
  const db = catalogDatabase(database);
  expect(
    catalogEntriesAt(db, 1, ids)
      .map(({ id }) => id)
      .toSorted(),
  ).toEqual(ids.toSorted());
});
