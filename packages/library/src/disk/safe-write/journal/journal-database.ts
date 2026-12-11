import { DatabaseSync } from 'node:sqlite';

// The apply journal's SQLite file: how it is opened, its tables, and who may use it. What its
// rows mean is in `apply-journal.ts`.

/**
 * How the file is opened. The exclusive lock keeps it to one writer. WAL, SQLite's write-ahead
 * log, puts each commit in a log beside the file. `synchronous = FULL` waits for the disk at every
 * commit, so a record is on disk before the change it describes starts, and `fullfsync` makes
 * macOS really flush its disk's cache rather than only hand the data to the disk. The log is
 * copied back into the file every 100 pages (400 KB) rather than SQLite's usual 1,000, which
 * keeps the journal under half a MB on disk: 5,000 ratings in a row grew the log to 4 MB with the
 * usual setting.
 */
const SETTINGS = `
  PRAGMA locking_mode = EXCLUSIVE;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA fullfsync = ON;
  PRAGMA wal_autocheckpoint = 100;
  PRAGMA journal_size_limit = 409600;
  PRAGMA foreign_keys = ON;
  BEGIN EXCLUSIVE;
  COMMIT;
`;

/** The tables, as version 1 of the journal's format. Table names match the types above. */
const TABLES = `
  CREATE TABLE journal_entries (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('in-place', 'swap', 'delete-original')),
    path TEXT NOT NULL,
    file_id TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms REAL NOT NULL,
    new_path TEXT,
    aside_path TEXT,
    new_file_id TEXT
  ) STRICT;
  CREATE TABLE byte_changes (
    entry_id INTEGER NOT NULL REFERENCES journal_entries (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    before BLOB NOT NULL,
    after BLOB NOT NULL,
    PRIMARY KEY (entry_id, position)
  ) STRICT, WITHOUT ROWID;
  PRAGMA user_version = 1;
`;

const FORMAT_VERSION = 1;

/** SQLite's code for a file another connection has locked. */
const SQLITE_BUSY = 5;

/** Brings the file's tables to the current format, or refuses a newer one. */
function migrate(database: DatabaseSync) {
  const { user_version: version } = database.prepare('PRAGMA user_version').get() as {
    user_version: number;
  };
  if (version === 0) {
    database.exec(`BEGIN; ${TABLES} COMMIT;`);
  } else if (version > FORMAT_VERSION) {
    throw new Error(`The apply journal is from a newer Prism (format ${version}). Update Prism.`);
  }
}

/** Whether `error` is SQLite saying another connection has the file locked. */
function isLocked(error: unknown): boolean {
  return (error as { errcode?: number }).errcode === SQLITE_BUSY;
}

/**
 * Opens the journal's file at `file` for this writer alone, creating its tables if need be.
 * Returns `null` if another writer has it open.
 */
export function openJournalDatabase(file: string): DatabaseSync | null {
  // No waiting: a journal in use stays in use until its writer closes.
  const database = new DatabaseSync(file, { timeout: 0 });
  try {
    database.exec(SETTINGS);
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    if (isLocked(error)) {
      return null;
    }
    throw error;
  }
}
