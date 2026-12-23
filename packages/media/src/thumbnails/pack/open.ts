/// <reference types="vite/client" />
import { openSqlite, WRITER_SETTINGS } from '@prism/shared/sqlite';
import type { MigrationMeta } from 'drizzle-orm/migrator';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { migrateSync } from 'drizzle-orm/sqlite-core/async/session';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** The index's file name, beside the pack files in the store's folder. */
const PACK_INDEX_FILE = 'pack-index.db';

/** How long a write waits for another connection before failing. */
const BUSY_TIMEOUT_MS = 5000;

/** Where Drizzle records the migrations it has applied. */
const MIGRATIONS_TABLE = '__drizzle_migrations';

/** Each migration's SQL, by its path, as `drizzle-kit generate` wrote it. */
const FILES = import.meta.glob<string>('./migrations/*/migration.sql', {
  eager: true,
  import: 'default',
  query: '?raw',
});

/** The packed thumbnail index's Drizzle connection and underlying SQLite client. */
export type PackIndex = NodeSQLiteDatabase & { $client: DatabaseSync };

/** A packed thumbnail index migrated by a newer build, which this build must not modify. */
export class NewerPackIndexError extends Error {
  override name = 'NewerPackIndexError';
}

function nameOf(file: string): string {
  return file.split('/').at(-2) ?? file;
}

function madeAt(name: string): number {
  const [year, month, day, hour, minute, second] = [0, 4, 6, 8, 10, 12].map((start, field) =>
    Number(name.slice(start, start + (field === 0 ? 4 : 2))),
  );
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day, hour, minute, second);
}

function bundledMigrations(): MigrationMeta[] {
  return Object.entries(FILES)
    .map(([file, sql]) => ({
      bps: true,
      folderMillis: madeAt(nameOf(file)),
      hash: createHash('sha256').update(sql).digest('hex'),
      name: nameOf(file),
      sql: sql.split('--> statement-breakpoint'),
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

function appliedMigrationNames(database: DatabaseSync): string[] {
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

function migrate(database: DatabaseSync): void {
  const known = bundledMigrations();
  const names = new Set(known.map((migration) => migration.name));
  const unknown = appliedMigrationNames(database).filter((name) => !names.has(name));
  if (unknown.length > 0) {
    throw new NewerPackIndexError(
      `The packed thumbnail index has newer migrations: ${unknown.join(', ')}.`,
    );
  }
  // Drizzle's own migrators reach the session the same way; its types keep it internal.
  const { session } = drizzle({ client: database }) as unknown as {
    session: Parameters<typeof migrateSync>[1];
  };
  migrateSync(known, session, { migrationsTable: MIGRATIONS_TABLE });
}

/**
 * Opens the packed thumbnail index at `file` (or `':memory:'` for tests) and runs any pending
 * migrations. Throws `NewerPackIndexError` if a newer build migrated the file further.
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
      migrate(connection);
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
