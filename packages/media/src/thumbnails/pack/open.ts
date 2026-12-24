/// <reference types="vite/client" />
import { type IndexDatabase, openIndexDatabase } from '#thumbnails/index-database';
import { deleteSqliteFiles, readMigrations } from '@prism/shared/sqlite';
import path from 'node:path';

/** The index's file name, beside the pack files in the store's folder. */
const PACK_INDEX_FILE = 'pack-index.db';

/** Each migration's SQL, by its path, as `drizzle-kit generate` wrote it. */
const MIGRATIONS = readMigrations(
  import.meta.glob<string>('./migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);

/** The packed thumbnail index's connection. */
export type PackIndex = IndexDatabase;

/**
 * Opens the packed thumbnail index at `file` (or `':memory:'` for tests) and runs any pending
 * migrations. Throws `NewerDatabaseError` if a newer build migrated the file further.
 */
export function openPackIndex(file: string): PackIndex {
  return openIndexDatabase(file, {
    databaseName: 'packed thumbnail index',
    migrations: MIGRATIONS,
  });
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
  deleteSqliteFiles(packIndexFile(directory));
}
