import { migrateOutbox } from '#database/migrate';
import { openDatabase } from '#database/open-database';
import { mkdirSync } from 'node:fs';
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
 * Creates the outbox at `file` if there is none, and brings its tables up to date. Unlike the
 * catalog, the outbox is the only copy of the edits it holds, so a file that cannot be opened, or
 * that a newer build migrated, is left as it is, and this throws.
 */
export function prepareOutbox(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  openDatabase(file, { kind: 'write', migrate: migrateOutbox }).close();
}

/**
 * Attaches the outbox at `file` to a connection of the catalog, so one query can read the two
 * together, as laying the outbox over the catalog needs. Writes go through it too, from the
 * writer's connection; a reader's stays read-only, as its settings make every attached file.
 */
export function attachOutbox(database: DatabaseSync, file: string): void {
  database.prepare(`ATTACH DATABASE ? AS ${OUTBOX_SCHEMA}`).run(file);
}
