import { migrateHostDatabase } from '#database/migrate';
import { openSqlite, WRITER_SETTINGS } from '@prism/shared/sqlite';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** Default SQLite file name inside the host's private SSD data directory. */
export const HOST_DB_FILE_NAME = 'host.db';

/** How long a write waits for another connection before failing. */
const BUSY_TIMEOUT_MS = 5000;

/** Host database connection passed into every repository query function. */
export type HostDatabase = NodeSQLiteDatabase & { $client: DatabaseSync };

/**
 * Opens the host's private SQLite database at `file` (or `':memory:'` for tests) in WAL mode and
 * applies any pending bundled migrations.
 */
export function openHostDatabase(file: string): HostDatabase {
  if (file !== ':memory:') {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  const database = openSqlite(file, {
    busyTimeoutMs: BUSY_TIMEOUT_MS,
    setUp: (connection) => {
      // WAL, SQLite's write-ahead log, lets authorization reads run without stalling behind writes.
      connection.exec(WRITER_SETTINGS);
      migrateHostDatabase(connection);
    },
  });
  return drizzle({ client: database });
}

/** Runs `write` inside an immediate transaction that holds the write lock from the start. */
export function runHostTransaction<Result>(db: HostDatabase, write: () => Result): Result {
  db.$client.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.$client.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.$client.isTransaction) {
      db.$client.exec('ROLLBACK');
    }
    throw error;
  }
}

/** Closes the underlying SQLite connection opened by `openHostDatabase`. */
export function closeHostDatabase(db: HostDatabase): void {
  db.$client.close();
}

/** Read-only SQLite connection to the standalone library catalog for numeric entry-ID lookups. */
export type CatalogLookupConnection = DatabaseSync;

/**
 * Opens the host's standalone library catalog file read-only (`PRAGMA query_only = ON`) so HTTP
 * routes can resolve numeric `entry` IDs by primary key in ~0.05 ms without blocking the writer.
 */
export function openCatalogLookup(catalogFile: string): CatalogLookupConnection {
  return openSqlite(catalogFile, {
    busyTimeoutMs: BUSY_TIMEOUT_MS,
    setUp: (connection) => {
      connection.exec('PRAGMA query_only = ON;');
    },
  });
}

/** Closes a read-only catalog lookup connection. */
export function closeCatalogLookup(connection: CatalogLookupConnection): void {
  connection.close();
}
