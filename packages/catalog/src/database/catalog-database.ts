import { sql } from 'drizzle-orm';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * A connection as the repositories query it. Every function in `repositories/` is one query,
 * taking the connection and what it asks about, and nothing else. What combines them, such as
 * views and writes, lives in the services in the feature folders beside it.
 */
export type CatalogDatabase = NodeSQLiteDatabase;

const rawConnections = new WeakMap<CatalogDatabase, DatabaseSync>();

/** A database's connection, as the repositories query it. */
export function catalogDatabase(database: DatabaseSync): CatalogDatabase {
  const db = drizzle({ client: database });
  rawConnections.set(db, database);
  return db;
}

/** Closes the underlying SQLite connection opened for `db`. */
export function closeCatalogDatabase(db: CatalogDatabase): void {
  const raw = rawConnections.get(db);
  if (!raw) {
    throw new Error('CatalogDatabase was not created through catalogDatabase().');
  }
  raw.close();
}

/**
 * Prepares a raw SQLite statement against the underlying `DatabaseSync` connection, for queries
 * Drizzle's builder cannot express directly (such as `INSERT OR REPLACE` during catch-up).
 */
export function prepareStatement(db: CatalogDatabase, query: string): StatementSync {
  const raw = rawConnections.get(db);
  if (!raw) {
    throw new Error('CatalogDatabase was not created through catalogDatabase().');
  }
  return raw.prepare(query);
}

/**
 * Runs `write` in one transaction, which takes the write lock from the start, and returns what it
 * returns.
 */
export function transaction<Result>(db: CatalogDatabase, write: () => Result): Result {
  // Kept outside, as Drizzle's types reject a callback that might return a promise.
  let result: { value: Result } | undefined;
  db.transaction(
    () => {
      result = { value: write() };
    },
    { behavior: 'immediate' },
  );
  return (result as { value: Result }).value;
}

/**
 * How many rows the connection's writes have inserted, updated or deleted since it opened, so a
 * write can tell whether it changed any.
 */
export function totalChanges(db: CatalogDatabase): number {
  const row = db.get<{ changes: number }>(sql`SELECT total_changes() AS changes`);
  return row?.changes ?? 0;
}

/**
 * A query built and prepared once per connection, for those run once per entry, such as the
 * writes of a library being read. Drizzle prepares a statement anew for every other query.
 */
export function preparedOnce<Query>(
  build: (db: CatalogDatabase) => Query,
): (db: CatalogDatabase) => Query {
  const prepared = new WeakMap<CatalogDatabase, Query>();
  return (db) => {
    let query = prepared.get(db);
    if (query === undefined) {
      query = build(db);
      prepared.set(db, query);
    }
    return query;
  };
}
