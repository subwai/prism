import type { FileState } from '#disk/safe-write/file-state';
import type { ByteChange } from '@prism/media';
import { DatabaseSync } from 'node:sqlite';

// The apply journal is a small SQLite file that records each change to an original before the
// change starts: which file, as it was, and what is about to happen to it. A power cut or crash
// partway through a change then leaves a record of it, and on the next start the writer looks at
// the disk, works out how far the change got, and finishes or undoes it (see `recovery.ts`).
// Once a change is done and checked, its record is deleted, so the journal holds only the few
// changes under way, however many files have ever been written.
//
// The journal belongs on a disk other than the library's, such as a host's SSD, and never inside
// the library: it must survive whatever happens to the library's own disk.
//
// One writer owns a journal at a time. It holds SQLite's exclusive lock on the file for as long
// as it has it open, so a second writer can't open it, and every record already in it when it is
// opened was left by a writer that is gone.

/** A record of one change to an original, kept until the change is done and checked. */
export type JournalEntry =
  | {
      /** Bytes written over in place, keeping the file's length. */
      kind: 'in-place';
      id: number;
      /** The file, as a library path (see `library-path.ts`). */
      path: string;
      /** The file just before the change. */
      before: FileState;
      /** Each run of bytes changed, with its bytes before and after. */
      changes: ByteChange[];
    }
  | {
      /** A new copy written beside the file and swapped in for it. */
      kind: 'swap';
      id: number;
      /** The file, as a library path. */
      path: string;
      /** The file just before the change. */
      before: FileState;
      /** Where the new copy is written, as a library path. */
      newPath: string;
      /** Where the original is moved aside to, as a library path. */
      asidePath: string;
      /** The new copy's file ID, once it is written whole, which the swapped-in file keeps. */
      newFileId: string | null;
    };

/** What a change of each kind records before it starts. */
type InPlaceRecord = Omit<Extract<JournalEntry, { kind: 'in-place' }>, 'id' | 'kind'>;
type SwapRecord = Omit<Extract<JournalEntry, { kind: 'swap' }>, 'id' | 'kind' | 'newFileId'>;

/** What opening a journal gives: the journal, or that another writer has it open. */
export type JournalOpening = { kind: 'opened'; journal: ApplyJournal } | { kind: 'in-use' };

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
    kind TEXT NOT NULL CHECK (kind IN ('in-place', 'swap')),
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

interface EntryRow {
  id: number;
  kind: 'in-place' | 'swap';
  path: string;
  file_id: string;
  size: number;
  mtime_ms: number;
  new_path: string | null;
  aside_path: string | null;
  new_file_id: string | null;
}

interface ByteChangeRow {
  position: number;
  before: Uint8Array;
  after: Uint8Array;
}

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

/** A write-ahead record of changes to originals; see the top of this file. */
export class ApplyJournal {
  readonly #database: DatabaseSync;
  /** IDs of the entries already here when it was opened, left by a writer that is gone. */
  readonly #leftOverIds: ReadonlySet<number>;

  private constructor(database: DatabaseSync) {
    this.#database = database;
    this.#leftOverIds = new Set(this.#allEntries().map((entry) => entry.id));
  }

  /**
   * Opens the journal at `file`, creating it if need be, or says another writer has it open.
   * `:memory:` keeps one for this session only, as tests do.
   */
  static open(file: string): JournalOpening {
    // No waiting: a journal in use stays in use until its writer closes.
    const database = new DatabaseSync(file, { timeout: 0 });
    try {
      database.exec(SETTINGS);
      migrate(database);
      return { journal: new ApplyJournal(database), kind: 'opened' };
    } catch (error) {
      database.close();
      if (isLocked(error)) {
        return { kind: 'in-use' };
      }
      throw error;
    }
  }

  /** Records a change of bytes in place, before it is written, and returns its entry's ID. */
  recordInPlace({ path, before, changes }: InPlaceRecord): number {
    return this.#inTransaction(() => {
      const id = this.#insertEntry({ before, kind: 'in-place', path });
      const insert = this.#database.prepare(
        'INSERT INTO byte_changes (entry_id, position, before, after) VALUES (?, ?, ?, ?)',
      );
      for (const change of changes) {
        insert.run(id, change.position, change.before, change.after);
      }
      return id;
    });
  }

  /** Records a swap, before its new copy is written, and returns its entry's ID. */
  recordSwap(record: SwapRecord): number {
    return this.#insertEntry({ ...record, kind: 'swap' });
  }

  /** Records the file ID of a swap's new copy, once it is written whole. */
  recordNewFileId(id: number, newFileId: string): void {
    this.#database
      .prepare('UPDATE journal_entries SET new_file_id = ? WHERE id = ?')
      .run(newFileId, id);
  }

  /** Deletes the record of a change that is done and checked, or undone. */
  remove(id: number): void {
    this.#database.prepare('DELETE FROM journal_entries WHERE id = ?').run(id);
  }

  /** The changes a writer that is gone left unfinished, still in the journal. */
  leftOver(): JournalEntry[] {
    return this.#allEntries().filter((entry) => this.#leftOverIds.has(entry.id));
  }

  /** How many changes are recorded, finished or not. */
  count(): number {
    const { count } = this.#database
      .prepare('SELECT count(*) AS count FROM journal_entries')
      .get() as { count: number };
    return count;
  }

  /** Closes the file, which lets another writer open it. */
  close(): void {
    if (this.#database.isOpen) {
      this.#database.close();
    }
  }

  #insertEntry(
    record:
      | ({ kind: 'in-place' } & Omit<InPlaceRecord, 'changes'>)
      | ({ kind: 'swap' } & SwapRecord),
  ): number {
    const { kind, path, before } = record;
    const swap = record.kind === 'swap' ? record : { asidePath: null, newPath: null };
    const { lastInsertRowid } = this.#database
      .prepare(
        `INSERT INTO journal_entries (kind, path, file_id, size, mtime_ms, new_path, aside_path)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kind, path, before.fileId, before.size, before.mtimeMs, swap.newPath, swap.asidePath);
    return Number(lastInsertRowid);
  }

  #inTransaction<Result>(work: () => Result): Result {
    this.#database.exec('BEGIN');
    try {
      const result = work();
      this.#database.exec('COMMIT');
      return result;
    } catch (error) {
      this.#database.exec('ROLLBACK');
      throw error;
    }
  }

  #allEntries(): JournalEntry[] {
    const rows = this.#database
      .prepare('SELECT * FROM journal_entries ORDER BY id')
      .all() as unknown as EntryRow[];
    return rows.map((row) => this.#entryFrom(row));
  }

  #entryFrom(row: EntryRow): JournalEntry {
    const before = { fileId: row.file_id, mtimeMs: row.mtime_ms, size: row.size };
    switch (row.kind) {
      case 'in-place': {
        return {
          before,
          changes: this.#changesOf(row.id),
          id: row.id,
          kind: row.kind,
          path: row.path,
        };
      }
      case 'swap': {
        return {
          asidePath: row.aside_path ?? '',
          before,
          id: row.id,
          kind: row.kind,
          newFileId: row.new_file_id,
          newPath: row.new_path ?? '',
          path: row.path,
        };
      }
      default: {
        // Never reached: the table's CHECK allows only the kinds above.
        return row.kind satisfies never;
      }
    }
  }

  #changesOf(id: number): ByteChange[] {
    const rows = this.#database
      .prepare(
        'SELECT position, before, after FROM byte_changes WHERE entry_id = ? ORDER BY position',
      )
      .all(id) as unknown as ByteChangeRow[];
    return rows.map(({ position, before, after }) => ({
      after: Buffer.from(after),
      before: Buffer.from(before),
      position,
    }));
  }
}
