import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// Brings a database's tables up to date with the migrations `drizzle-kit generate` wrote, which
// each build bundles. Not Drizzle's own migrator: it reads what was applied before taking the write
// lock, so two processes opening one database at once would both apply the same migration; its
// public form reads migrations only from a folder on disk; and it doesn't refuse a database from
// a newer build. The table and rows it keeps are the ones kept here, so either can read the other's.

/** Where the migrations applied are recorded, in the table Drizzle's migrator keeps. */
const MIGRATIONS_TABLE = '__drizzle_migrations';

/** One change to a database's tables. */
export interface Migration {
  /** Its folder's name: when it was made, then what it does, such as `20261108051323_initial`. */
  name: string;
  /** When it was made. */
  madeAtMs: number;
  /** The SHA-256 of its SQL, which Drizzle's table keeps too. */
  hash: string;
  statements: string[];
}

/** A database written by a newer build of the app, which this one must not change. */
export class NewerDatabaseError extends Error {
  override name = 'NewerDatabaseError';
  /** The migrations recorded in the database that this build does not know. */
  readonly unknownMigrations: string[];

  constructor(databaseName: string, unknownMigrations: string[]) {
    super(
      `The ${databaseName} has migrations this build does not know: ${unknownMigrations.join(', ')}.`,
    );
    this.unknownMigrations = unknownMigrations;
  }
}

/** When a migration was made, from the `YYYYMMDDHHMMSS` its name starts with. */
function madeAtOf(name: string): number {
  const [year, month, day, hour, minute, second] = [0, 4, 6, 8, 10, 12].map((start, field) =>
    Number(name.slice(start, start + (field === 0 ? 4 : 2))),
  );
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day, hour, minute, second);
}

/** Reads bundled migrations, given each one's SQL by its file's path, and returns the oldest first. */
export function readMigrations(sqlByPath: Record<string, string>): Migration[] {
  return Object.entries(sqlByPath)
    .map(([file, sql]) => {
      // The path ends in the migration's folder and `migration.sql`.
      const name = file.split('/').at(-2) ?? file;
      return {
        hash: createHash('sha256').update(sql).digest('hex'),
        madeAtMs: madeAtOf(name),
        name,
        statements: sql.split('--> statement-breakpoint'),
      };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/** The names of the migrations `database` has had, none for a new one. */
export function appliedMigrationNames(database: DatabaseSync): string[] {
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

/** A database to bring up to date, and the migrations it should have. */
export interface MigrationTarget {
  database: DatabaseSync;
  /** What to call the database in an error, such as "photo index". */
  databaseName: string;
  /** Every migration this build has, from `readMigrations`. */
  known: Migration[];
}

/**
 * The known migrations the database has not had. Throws `NewerDatabaseError` if it has had one
 * this build does not know.
 */
export function pendingMigrations({ database, databaseName, known }: MigrationTarget): Migration[] {
  const applied = appliedMigrationNames(database);
  const knownNames = new Set(known.map((migration) => migration.name));
  const unknown = applied.filter((name) => !knownNames.has(name));
  if (unknown.length > 0) {
    throw new NewerDatabaseError(databaseName, unknown);
  }
  return known.filter((migration) => !applied.includes(migration.name));
}

/**
 * Applies the known migrations the database has not had, all of them or none, and returns their
 * names. Throws `NewerDatabaseError`, and changes nothing, if a newer build migrated it further.
 */
export function applyMigrations(target: MigrationTarget): string[] {
  // An up-to-date database, as at almost every launch, never waits for the write lock.
  if (pendingMigrations(target).length === 0) {
    return [];
  }
  const { database } = target;
  database.exec('BEGIN IMMEDIATE');
  try {
    // Read again now that this holds the write lock: another process may have just applied them.
    const pending = pendingMigrations(target);
    runMigrations(database, pending);
    database.exec('COMMIT');
    return pending.map((migration) => migration.name);
  } catch (error) {
    if (database.isTransaction) {
      database.exec('ROLLBACK');
    }
    throw error;
  }
}

/** Runs each of `migrations` and records it, inside the caller's transaction. */
function runMigrations(database: DatabaseSync, migrations: Migration[]) {
  database.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
    id INTEGER PRIMARY KEY,
    hash text NOT NULL,
    created_at numeric,
    name text,
    applied_at TEXT
  )`);
  const record = database.prepare(
    `INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)`,
  );
  const appliedAt = new Date().toISOString();
  for (const { hash, madeAtMs, name, statements } of migrations) {
    for (const statement of statements) {
      database.exec(statement);
    }
    record.run(hash, madeAtMs, name, appliedAt);
  }
}
