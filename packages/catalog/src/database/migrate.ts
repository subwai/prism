/// <reference types="vite/client" />
import {
  appliedMigrationNames,
  applyMigrations,
  type Migration,
  type MigrationTarget,
  NewerDatabaseError,
  pendingMigrations,
  readMigrations,
} from '@prism/shared/sqlite';
import type { DatabaseSync } from 'node:sqlite';

/**
 * How long a database waits for another process's upgrade of it to finish, which on a catalog
 * of millions of entries takes a minute or so, before giving up.
 */
const UPGRADE_WAIT_MS = 10 * 60_000;

/** Each database's migrations: their SQL as `drizzle-kit generate` wrote it, by its path. */
const INDEX_MIGRATIONS = readMigrations(
  import.meta.glob<string>('./photo-index/migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);
const RATINGS_MIGRATIONS = readMigrations(
  import.meta.glob<string>('./ratings/migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);
const OUTBOX_MIGRATIONS = readMigrations(
  import.meta.glob<string>('./outbox/migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);

/**
 * Migrations that leave much of the file free, as one that makes a large table afresh, which
 * SQLite only reuses as rows come: once one is applied, the file is vacuumed down to what it
 * holds; see `vacuum`.
 */
const VACUUMING = new Set(['20261116051323_folders', '20261116202947_removed-details']);

/**
 * Brings a database's tables up to date. `upgrading` is called first when a database with tables
 * already has migrations to apply. On a large database that can take a minute; on a new one it
 * takes no time. Once one of `VACUUMING` is applied to a database that had tables, the file is
 * vacuumed too, before this returns, so under the same notice.
 */
function migrate(target: MigrationTarget, upgrading: () => void = () => null) {
  const { database, databaseName } = target;
  if (pendingMigrations(target).length === 0) {
    return;
  }
  const isUpgrade = appliedMigrationNames(database).length > 0;
  if (isUpgrade) {
    upgrading();
  }
  waitingForUpgrades(database, () => {
    const appliedNow = applyMigrations(target);
    if (isUpgrade && appliedNow.some((name) => VACUUMING.has(name))) {
      vacuum(database, databaseName);
    }
  });
}

/**
 * Runs `upgrade` with the database waiting as long as another process's upgrade can take for
 * the write lock, rather than its usual few seconds, and then sets the usual wait back. A
 * `PRAGMA` statement reads or changes one of SQLite's settings for the connection.
 */
function waitingForUpgrades(database: DatabaseSync, upgrade: () => void) {
  const { timeout } = database.prepare('PRAGMA busy_timeout').get() as { timeout: number };
  database.exec(`PRAGMA busy_timeout = ${UPGRADE_WAIT_MS}`);
  try {
    upgrade();
  } finally {
    database.exec(`PRAGMA busy_timeout = ${timeout}`);
  }
}

/**
 * Rewrites the database without the pages its migrations left free, so the file shrinks, and the
 * WAL, SQLite's write-ahead log, the rewrite went through with it. `VACUUM` cannot run in a
 * transaction, so it follows the migrations' once they are committed, waiting as they do for
 * another library's worker's write, and those waiting for the upgrade wait for it in turn. The
 * migrations are in either way, so a file that cannot be vacuumed, such as one with no room for the
 * copy it makes, is left as it is.
 */
function vacuum(database: DatabaseSync, databaseName: string) {
  try {
    database.exec('VACUUM');
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (error) {
    process.emitWarning(`The ${databaseName} could not be vacuumed: ${String(error)}`);
  }
}

/** Brings the photo index's tables up to date; see `migrate`. */
export function migrateIndex(database: DatabaseSync, upgrading?: () => void): void {
  migrate({ database, databaseName: 'photo index', known: INDEX_MIGRATIONS }, upgrading);
}

/** Brings the ratings file's tables up to date; see `migrate`. */
export function migrateRatings(database: DatabaseSync): void {
  migrate({ database, databaseName: 'ratings file', known: RATINGS_MIGRATIONS });
}

/** Brings the outbox's tables up to date; see `migrate`. */
export function migrateOutbox(database: DatabaseSync): void {
  migrate({ database, databaseName: 'outbox', known: OUTBOX_MIGRATIONS });
}

/** The sorted names of all photo-index migrations bundled into this build. */
export function knownIndexMigrations(): string[] {
  return INDEX_MIGRATIONS.map((migration) => migration.name);
}

/** How an index file's applied migrations compare against the migrations this build knows. */
export type MigrationCheck =
  | { kind: 'compatible'; applied: string[] }
  | { kind: 'olderSchema'; applied: string[]; pending: string[] }
  | { kind: 'newerSchema'; applied: string[]; unknownMigrations: string[] };

/** Compares `database`'s applied migrations against this build's photo-index migrations. */
export function checkIndexMigrations(database: DatabaseSync): MigrationCheck {
  return checkMigrations(database, INDEX_MIGRATIONS);
}

/** Compares `database`'s applied migrations against this build's outbox migrations. */
export function checkOutboxMigrations(database: DatabaseSync): MigrationCheck {
  return checkMigrations(database, OUTBOX_MIGRATIONS);
}

/** Compares `database`'s applied migrations against the `known` ones. */
function checkMigrations(database: DatabaseSync, known: Migration[]): MigrationCheck {
  const applied = appliedMigrationNames(database);
  try {
    const pending = pendingMigrations({ database, databaseName: 'database', known });
    return pending.length === 0
      ? { applied, kind: 'compatible' }
      : { applied, kind: 'olderSchema', pending: pending.map((migration) => migration.name) };
  } catch (error) {
    if (error instanceof NewerDatabaseError) {
      return { applied, kind: 'newerSchema', unknownMigrations: error.unknownMigrations };
    }
    throw error;
  }
}
