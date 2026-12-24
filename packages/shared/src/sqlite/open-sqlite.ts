import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The settings a database that is written to starts with, as SQLite's `PRAGMA` statements,
 * which change how the connection works. WAL, SQLite's write-ahead log, puts each write in a
 * file beside the database first, so readers keep reading the last finished write rather than
 * waiting for the one under way. The file keeps that mode, so readers opened later read the same
 * way. `synchronous = NORMAL` waits for the disk less often, which WAL keeps safe.
 */
export const WRITER_SETTINGS = 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;';

/** How long a write waits for another connection's, unless its database needs another time. */
const BUSY_TIMEOUT_MS = 5000;

/** How to open a database file; see `openSqlite`. */
interface SqliteOptions {
  /** How long a write waits for another connection's write to finish before it fails: 5 s if left out. */
  busyTimeoutMs?: number;
  /** Gets the connection ready, such as with its settings and its tables brought up to date. */
  setUp: (database: DatabaseSync) => void;
}

/**
 * Opens the SQLite database at `file` and sets it up, closing it again if setting it up fails,
 * so a file that cannot be used is not left open.
 */
export function openSqlite(
  file: string,
  { busyTimeoutMs = BUSY_TIMEOUT_MS, setUp }: SqliteOptions,
): DatabaseSync {
  const database = new DatabaseSync(file, { timeout: busyTimeoutMs });
  try {
    setUp(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * Opens the SQLite database at `file`, or one in memory for `:memory:`, to write to it, making its
 * folder if need be. `migrate` brings its tables up to date.
 */
export function openSqliteToWrite(
  file: string,
  { busyTimeoutMs, migrate }: { busyTimeoutMs?: number; migrate: (database: DatabaseSync) => void },
): DatabaseSync {
  if (file !== ':memory:') {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  return openSqlite(file, {
    busyTimeoutMs,
    setUp: (database) => {
      database.exec(WRITER_SETTINGS);
      migrate(database);
    },
  });
}

/**
 * Deletes the files SQLite keeps beside the database at `file`, if there are any: its write-ahead
 * log and that log's index.
 */
export function deleteSqliteSidecars(file: string): void {
  for (const suffix of ['-wal', '-shm']) {
    rmSync(`${file}${suffix}`, { force: true });
  }
}

/**
 * Deletes the database at `file`, if it is there, with the files SQLite keeps beside it. Those go
 * first, so a crash in between never leaves a log for the next database of that name to find.
 */
export function deleteSqliteFiles(file: string): void {
  deleteSqliteSidecars(file);
  rmSync(file, { force: true });
}
