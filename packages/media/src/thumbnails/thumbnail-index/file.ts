/// <reference types="vite/client" />
import {
  applyMigrations,
  NewerDatabaseError,
  openSqlite,
  readMigrations,
  WRITER_SETTINGS,
} from '@prism/shared/sqlite';
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Every library worker and the main process share the file. Their writes are a few rows at a
 * time, so one waits at most this long for another's; the main process waits too, so it is short.
 */
const BUSY_TIMEOUT_MS = 1000;

/** Each migration's SQL, by its path, as `drizzle-kit generate` wrote it. */
const MIGRATIONS = readMigrations(
  import.meta.glob<string>('./migrations/*/migration.sql', {
    eager: true,
    import: 'default',
    query: '?raw',
  }),
);

/** The thumbnail index's connection, as `queries.ts` queries it, and the SQLite file under it. */
export type ThumbnailIndex = NodeSQLiteDatabase & { $client: DatabaseSync };

/** Opens the index's file and brings its tables up to date. */
function connect(file: string) {
  const database = openSqlite(file, {
    busyTimeoutMs: BUSY_TIMEOUT_MS,
    setUp: (connection) => {
      // WAL, SQLite's write-ahead log, lets the workers and the main process read while one writes.
      connection.exec(WRITER_SETTINGS);
      applyMigrations({ database: connection, databaseName: 'thumbnail index', known: MIGRATIONS });
    },
  });
  return drizzle({ client: database });
}

/**
 * Opens the thumbnail index at `file`: started afresh if it cannot be read, as the cache folder
 * can fill it again, or kept in memory this session if it cannot be written, or a newer build
 * migrated it. An index in memory starts empty and is never filled from the folder, so this
 * session leaves pruning to the processes that have the file.
 */
export function openThumbnailIndex(file: string): ThumbnailIndex {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    return connect(file);
  } catch (error) {
    // A newer build's index is that build's to keep.
    if (!(error instanceof NewerDatabaseError)) {
      for (const suffix of ['', '-wal', '-shm']) {
        rmSync(`${file}${suffix}`, { force: true });
      }
    }
  }
  try {
    return connect(file);
  } catch (error) {
    process.emitWarning(`The thumbnail index is kept in memory: ${String(error)}`);
    return connect(':memory:');
  }
}
