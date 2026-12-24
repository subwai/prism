import { migrateHostDatabase } from '#database/migrate';
import { openSqlite, openSqliteToWrite } from '@prism/shared/sqlite';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import type { DatabaseSync } from 'node:sqlite';

/** Default SQLite file name inside the host's private SSD data directory. */
export const HOST_DB_FILE_NAME = 'host.db';

/** Host database connection passed into every repository query function. */
export type HostDatabase = NodeSQLiteDatabase & { $client: DatabaseSync };

/**
 * Opens the host's private SQLite database at `file` (or `':memory:'` for tests) in WAL mode and
 * applies any pending bundled migrations.
 */
export function openHostDatabase(file: string): HostDatabase {
  return drizzle({ client: openSqliteToWrite(file, { migrate: migrateHostDatabase }) });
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
    setUp: (connection) => {
      connection.exec('PRAGMA query_only = ON;');
    },
  });
}

/** Closes a read-only catalog lookup connection. */
export function closeCatalogLookup(connection: CatalogLookupConnection): void {
  connection.close();
}
