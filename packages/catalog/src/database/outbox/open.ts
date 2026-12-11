import { checkOutboxMigrations, migrateOutbox } from '#database/migrate';
import { openDatabase } from '#database/open-database';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The schema name the outbox is attached under. Its tables' names differ from the catalog's, so
 * queries name them without it, and SQLite finds them in the outbox.
 */
const OUTBOX_SCHEMA = 'outbox';

/**
 * Where the outbox of the per-host catalog at `catalogFile` lives: beside it, under a name of its
 * own, so a snapshot swap or a catch-up, which replace the catalog file and its `-wal` and `-shm`
 * files, never touch it.
 */
export function outboxFileBeside(catalogFile: string): string {
  const { dir, name } = path.parse(catalogFile);
  return path.join(dir, `${name}.outbox.db`);
}

/**
 * Whether this build can use an outbox: `current` if it knows every migration the file has had,
 * or `newer` if a newer build migrated it. A newer outbox is left exactly as it is: nothing lays it
 * over the catalog or writes to it, so the library still opens, and the app can ask to update
 * Prism to see and send the edits waiting in it.
 */
export type OutboxCheck =
  | { kind: 'current' }
  | {
      kind: 'newer';
      /** The migrations the file has had that this build doesn't know. */
      unknownMigrations: string[];
      /** How many notes wait in it, if its `notes` table can still be counted. */
      waitingNotes: number | null;
    };

/** Checks the outbox at `file` without changing it, through a connection that only reads. */
function checkOutbox(file: string): OutboxCheck {
  if (!existsSync(file)) {
    return { kind: 'current' };
  }
  const database = openDatabase(file, { cache: 'standard', kind: 'read' });
  try {
    const check = checkOutboxMigrations(database);
    if (check.kind !== 'newerSchema') {
      return { kind: 'current' };
    }
    return {
      kind: 'newer',
      unknownMigrations: check.unknownMigrations,
      waitingNotes: countNotes(database),
    };
  } finally {
    database.close();
  }
}

/** How many notes `database`, an outbox of any build, holds; `null` if it can't be counted. */
function countNotes(database: DatabaseSync): number | null {
  try {
    const row = database.prepare('SELECT count(*) AS count FROM notes').get() as { count: number };
    return row.count;
  } catch {
    // A newer build may have renamed or reshaped the table.
    return null;
  }
}

/**
 * Creates the outbox at `file` if there is none, and brings its tables up to date, unless a newer
 * build migrated it, which is left as it is. The outbox is the only copy of the edits it holds,
 * so a file that cannot be opened is never removed: this throws.
 */
export function prepareOutbox(file: string): OutboxCheck {
  const check = checkOutbox(file);
  if (check.kind === 'current') {
    mkdirSync(path.dirname(file), { recursive: true });
    openDatabase(file, { kind: 'write', migrate: migrateOutbox }).close();
  }
  return check;
}

/**
 * Attaches the outbox at `file` to a connection of the catalog, so one query can read the two
 * together, as laying the outbox over the catalog needs, unless a newer build migrated it. Writes
 * go through it too, from the writer's connection; a reader's stays read-only, as its settings
 * make every attached file.
 */
export function attachOutbox(database: DatabaseSync, file: string): OutboxCheck {
  const check = checkOutbox(file);
  if (check.kind === 'current') {
    database.prepare(`ATTACH DATABASE ? AS ${OUTBOX_SCHEMA}`).run(file);
  }
  return check;
}
