import { openSqlite, WRITER_SETTINGS } from '@prism/shared/sqlite';
import type { DatabaseSync } from 'node:sqlite';

// Each open library has its own photo worker, whose catalog writer opens these same files. One
// writer waits this long for another's write to finish.
const BUSY_TIMEOUT_MS = 5000;

/**
 * What a connection is for: writing the database, after bringing its tables up to date with
 * `migrate`; only reading it (a reader of the photo index keeps a `large` cache in memory, as
 * the window's reads go through it); or running snapshot and WAL maintenance (`VACUUM INTO` or
 * `wal_checkpoint`), which SQLite disallows under `PRAGMA query_only = ON`.
 */
export type OpenMode =
  | { kind: 'write'; migrate: (database: DatabaseSync) => void }
  | { kind: 'read'; cache: 'standard' | 'large' }
  | { kind: 'snapshot' };

/**
 * The settings a reader starts with, as SQLite's `PRAGMA` statements, which change how a connection
 * works: it can only read, and a `large` cache is 64 MB. A writer starts with `WRITER_SETTINGS`,
 * which puts the file in WAL mode (SQLite's write-ahead log), so readers read the last finished
 * write rather than wait for the one under way.
 */
const READER_SETTINGS = {
  large: 'PRAGMA query_only = ON; PRAGMA cache_size = -65536;',
  standard: 'PRAGMA query_only = ON;',
};

/** Opens the database at `file` for `mode`, closing it again if setting it up fails. */
export function openDatabase(
  file: string,
  mode: OpenMode,
  busyTimeoutMs = BUSY_TIMEOUT_MS,
): DatabaseSync {
  return openSqlite(file, {
    busyTimeoutMs,
    setUp: (database) => setUp(database, mode),
  });
}

/**
 * Runs a SQLite WAL (write-ahead log) checkpoint on `database`. `PASSIVE` checkpoints frames
 * without blocking readers; `TRUNCATE` resets the WAL file to zero bytes when no reader blocks it.
 */
export function checkpointWal(
  database: DatabaseSync,
  mode: 'PASSIVE' | 'TRUNCATE',
): { busy: number; log: number; checkpointed: number } {
  const row = database.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
    | { busy: number; log: number; checkpointed: number }
    | undefined;
  return row ?? { busy: 0, checkpointed: 0, log: 0 };
}

/**
 * Flushes the WAL into the main database file and switches back to the single-file `DELETE`
 * journal mode so the file can be swapped atomically without WAL sidecars.
 */
export function switchToDeleteJournal(database: DatabaseSync): void {
  database.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
}

function setUp(database: DatabaseSync, mode: OpenMode) {
  switch (mode.kind) {
    case 'write': {
      database.exec(WRITER_SETTINGS);
      mode.migrate(database);
      break;
    }
    case 'read': {
      database.exec(READER_SETTINGS[mode.cache]);
      break;
    }
    case 'snapshot': {
      break;
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      mode satisfies never;
    }
  }
}
