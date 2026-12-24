/// <reference types="vite/client" />
import { applyMigrations, readMigrations } from '@prism/shared/sqlite';
import type { DatabaseSync } from 'node:sqlite';

/** Each migration's SQL, by its path, as `drizzle-kit generate` wrote it. */
const MIGRATIONS = readMigrations(
  import.meta.glob<string>('./migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);

/** Brings `host.db` up to date; throws `NewerDatabaseError` if a newer build migrated it further. */
export function migrateHostDatabase(database: DatabaseSync): void {
  applyMigrations({ database, databaseName: 'host database', known: MIGRATIONS });
}
