/// <reference types="vite/client" />
import { applyMigrations, openSqlite, readMigrations, WRITER_SETTINGS } from '@prism/shared/sqlite';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** The index's file name, beside the pack files in the store's folder. */
const PACK_INDEX_FILE = 'pack-index.db';

/** How long a write waits for another connection before failing. */
const BUSY_TIMEOUT_MS = 5000;

/** Each migration's SQL, by its path, as `drizzle-kit generate` wrote it. */
const MIGRATIONS = readMigrations(
  import.meta.glob<string>('./migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);

/** The packed thumbnail index's Drizzle connection and underlying SQLite client. */
export type PackIndex = NodeSQLiteDatabase & { $client: DatabaseSync };

/**
 * Opens the packed thumbnail index at `file` (or `':memory:'` for tests) and runs any pending
 * migrations. Throws `NewerDatabaseError` if a newer build migrated the file further.
 */
export function openPackIndex(file: string): PackIndex {
  if (file !== ':memory:') {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  const database = openSqlite(file, {
    busyTimeoutMs: BUSY_TIMEOUT_MS,
    setUp: (connection) => {
      // WAL, SQLite's write-ahead log, lets reads run without waiting behind appends.
      connection.exec(WRITER_SETTINGS);
      applyMigrations({
        database: connection,
        databaseName: 'packed thumbnail index',
        known: MIGRATIONS,
      });
    },
  });
  return drizzle({ client: database });
}

/** Where the index of the store in `directory` is. */
export function packIndexFile(directory: string): string {
  return path.join(directory, PACK_INDEX_FILE);
}

/**
 * Closes `index`, the index of the store in `directory`, and deletes its files. Deleting two
 * million rows would take many seconds instead, and leave the file as large as it was. It never
 * waits, so if a new index is opened straight after, no other call sees the store without one.
 */
export function deletePackIndex(directory: string, index: PackIndex): void {
  index.$client.close();
  for (const suffix of ['-wal', '-shm', '']) {
    rmSync(`${packIndexFile(directory)}${suffix}`, { force: true });
  }
}
