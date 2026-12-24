import { applyMigrations, type Migration, openSqliteToWrite } from '@prism/shared/sqlite';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import type { DatabaseSync } from 'node:sqlite';

// What the two indexes of thumbnails have in common: the one of the app's cache folder, and the
// one of a host's packs. Each is a small SQLite database.

/** A thumbnail index's connection, as its `queries.ts` queries it, and the SQLite file under it. */
export type IndexDatabase = NodeSQLiteDatabase & { $client: DatabaseSync };

/**
 * Opens the index at `file`, or one in memory for `:memory:`, and brings its tables up to date.
 * Throws `NewerDatabaseError` if a newer build migrated it further.
 */
export function openIndexDatabase(
  file: string,
  options: { busyTimeoutMs?: number; databaseName: string; migrations: Migration[] },
): IndexDatabase {
  const { busyTimeoutMs, databaseName, migrations } = options;
  const client = openSqliteToWrite(file, {
    busyTimeoutMs,
    migrate: (database) => applyMigrations({ database, databaseName, known: migrations }),
  });
  return drizzle({ client });
}

/** Runs `write` in one transaction, which takes the write lock from the start. */
export function transaction(db: IndexDatabase, write: () => void): void {
  db.transaction(write, { behavior: 'immediate' });
}
