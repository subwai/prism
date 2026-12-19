/// <reference types="vite/client" />
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/** Where Drizzle records migrations that have been applied to this database. */
const MIGRATIONS_TABLE = '__drizzle_migrations';

/** Each migration's SQL, bundled into the host build from `drizzle-kit generate` output. */
const MIGRATION_FILES = import.meta.glob<string>('./migrations/*/migration.sql', {
  eager: true,
  import: 'default',
  query: '?raw',
});

/** Raised when `host.db` contains migrations from a newer Prism Host build. */
export class NewerHostDatabaseError extends Error {
  override name = 'NewerHostDatabaseError';

  constructor(unknownMigrations: readonly string[]) {
    super(
      `The host database has migrations this build does not know: ${unknownMigrations.join(', ')}.`,
    );
  }
}

interface BundledMigration {
  folderMillis: number;
  hash: string;
  name: string;
  statements: string[];
}

function migrationNameFromPath(filePath: string): string {
  return filePath.split('/').at(-2) ?? filePath;
}

function migrationTimestampMs(name: string): number {
  const [year, month, day, hour, minute, second] = [0, 4, 6, 8, 10, 12].map((start, index) =>
    Number(name.slice(start, start + (index === 0 ? 4 : 2))),
  );
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day, hour, minute, second);
}

function readBundledMigrations(): BundledMigration[] {
  return Object.entries(MIGRATION_FILES)
    .map(([filePath, sqlText]) => ({
      folderMillis: migrationTimestampMs(migrationNameFromPath(filePath)),
      hash: createHash('sha256').update(sqlText).digest('hex'),
      name: migrationNameFromPath(filePath),
      statements: sqlText
        .split('--> statement-breakpoint')
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0),
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

function readAppliedMigrationNames(database: DatabaseSync): string[] {
  const table = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(MIGRATIONS_TABLE);
  if (!table) {
    return [];
  }
  const rows = database.prepare(`SELECT name FROM ${MIGRATIONS_TABLE}`).all() as {
    name: string;
  }[];
  return rows.map((row) => row.name);
}

function findPendingMigrations(
  known: readonly BundledMigration[],
  appliedNames: readonly string[],
): BundledMigration[] {
  const knownNames = new Set(known.map((migration) => migration.name));
  const unknown = appliedNames.filter((name) => !knownNames.has(name));
  if (unknown.length > 0) {
    throw new NewerHostDatabaseError(unknown);
  }
  const appliedSet = new Set(appliedNames);
  return known.filter((migration) => !appliedSet.has(migration.name));
}

/**
 * Brings `host.db` up to date in one immediate write transaction so concurrent opens cannot apply
 * the same migration twice. Refuses databases migrated by a newer build.
 */
export function migrateHostDatabase(database: DatabaseSync): void {
  const known = readBundledMigrations();
  if (findPendingMigrations(known, readAppliedMigrationNames(database)).length === 0) {
    return;
  }

  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      id INTEGER PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric,
      name text,
      applied_at TEXT
    )`);

    const toApply = findPendingMigrations(known, readAppliedMigrationNames(database));
    const record = database.prepare(
      `INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)`,
    );
    const appliedAt = new Date().toISOString();

    for (const migration of toApply) {
      for (const statement of migration.statements) {
        database.exec(statement);
      }
      record.run(migration.hash, migration.folderMillis, migration.name, appliedAt);
    }

    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) {
      database.exec('ROLLBACK');
    }
    throw error;
  }
}
