import {
  type CatalogDatabase,
  catalogDatabase,
  closeCatalogDatabase,
} from '#database/catalog-database';
import type { StandaloneCatalogFiles } from '#database/connections';
import { checkIndexMigrations, migrateIndex, type MigrationCheck } from '#database/migrate';
import { checkpointWal, openDatabase, switchToDeleteJournal } from '#database/open-database';
import { deleteSqliteFiles, deleteSqliteSidecars, NewerDatabaseError } from '@prism/shared/sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The index file's name. Its tables change through migrations, so it keeps this name; files of
 * the versions before them, such as `photo-index-v5.db`, are removed in time as stale caches.
 */
export const INDEX_FILE_NAME = 'photo-index.db';

/** Options for opening or preparing a photo index for writing. */
export interface OpenIndexOptions {
  /** Called before applying migrations to an index that already has tables. */
  onUpgrading?: () => void;
  /** How long the connection waits for another writer's lock; defaults to 5 s. */
  busyTimeoutMs?: number;
}

/** Opens the index at `file`, bringing its tables up to date; see `migrateIndex`. */
export function openIndexToWrite(file: string, options: OpenIndexOptions = {}): DatabaseSync {
  return openDatabase(
    file,
    {
      kind: 'write',
      migrate: (database) => migrateIndex(database, options.onUpgrading),
    },
    options.busyTimeoutMs,
  );
}

/**
 * Opens the index at `file` to read only, beside the connection that writes it, with a large
 * cache, as every read of the window goes through it; see `openDatabase`.
 */
export function openIndexToRead(file: string): DatabaseSync {
  return openDatabase(file, { cache: 'large', kind: 'read' });
}

/** Read-only handle to a standalone catalog for direct synchronous entry lookups. */
export type CatalogLookup = CatalogDatabase;

/**
 * Opens the catalog at `file` read-only (`PRAGMA query_only = ON`) so callers such as Prism Host
 * can resolve entries directly (~0.05 ms) without blocking or going through the writer thread.
 */
export function openCatalogLookup(file: string): CatalogLookup {
  return catalogDatabase(openDatabase(file, { cache: 'standard', kind: 'read' }));
}

/** Closes a read-only catalog lookup handle opened by `openCatalogLookup`. */
export function closeCatalogLookup(lookup: CatalogLookup): void {
  closeCatalogDatabase(lookup);
}

/**
 * Opens the index at `file` for snapshot creation (`VACUUM INTO`) or WAL checkpointing without
 * running migrations or setting `PRAGMA query_only = ON`.
 */
export function openIndexForSnapshot(file: string): DatabaseSync {
  return openDatabase(file, { kind: 'snapshot' });
}

/** Opens `file` once, applying its migrations, and closes it; throws if it can't be opened. */
function checkOpens(file: string, options?: OpenIndexOptions) {
  openIndexToWrite(file, options).close();
  return file;
}

/** SQLite's result codes for a file that is not a database, or one that is damaged. */
const DAMAGED_FILE_CODES = new Set([11, 26]);

/** Whether `error` means the file is damaged, rather than busy, a newer build's or unwritable. */
function isDamaged(error: unknown) {
  // node:sqlite gives the extended code, whose low byte is the primary one.
  const code = (error as { errcode?: unknown }).errcode;
  return typeof code === 'number' && DAMAGED_FILE_CODES.has(code % 256);
}

/** Warns that the catalog lives in memory this session, because its file could not be opened. */
function fallBackToMemory(error: unknown) {
  process.emitWarning(`The photo index is kept in memory: ${String(error)}`);
  return ':memory:';
}

/**
 * The index file a library keeps its catalog in: `file`, started afresh if it is damaged, or
 * `:memory:` for this session only if it cannot be opened otherwise. It is a cache, never the
 * source of truth, but one of a library on a network share takes hours to make again, so only a
 * damaged file is ever removed: a busy one, a newer build's or one that cannot be written is
 * kept for the next launch. `upgrading` is called first when its tables have migrations to apply.
 */
export function prepareIndex(file: string, options?: OpenIndexOptions): string {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    return checkOpens(file, options);
  } catch (error) {
    if (!isDamaged(error)) {
      return fallBackToMemory(error);
    }
    deleteSqliteFiles(file);
  }
  try {
    return checkOpens(file);
  } catch (error) {
    return fallBackToMemory(error);
  }
}

/** Outcome of preparing a standalone per-host catalog file. */
export type PreparedHostCatalog =
  | {
      kind: 'ready';
      /** Standalone catalog files descriptor ready for read/write use. */
      files: StandaloneCatalogFiles;
    }
  | {
      kind: 'readOnlyNewer';
      /** Standalone catalog files descriptor opened read-only because of newer migrations. */
      files: StandaloneCatalogFiles;
      /** Migrations present in the catalog that this build does not know. */
      unknownMigrations: string[];
    };

/**
 * Prepares a standalone per-host catalog file at `file`. Unlike the shared local catalog, a file
 * migrated by a newer build is opened read-only (returning `readOnlyNewer`) so the caller can
 * keep browsing and ask the user to update Prism rather than falling back to an empty in-memory
 * catalog. A corrupt file is removed and created afresh.
 */
export function prepareHostCatalog(file: string, upgrading?: () => void): PreparedHostCatalog {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    checkOpens(file, { onUpgrading: upgrading });
    return { files: { file, kind: 'standalone' }, kind: 'ready' };
  } catch (error) {
    if (error instanceof NewerDatabaseError) {
      // Confirm the file can be read without modifying it.
      openIndexToRead(file).close();
      return {
        files: { file, kind: 'standalone', readOnly: true },
        kind: 'readOnlyNewer',
        unknownMigrations: error.unknownMigrations,
      };
    }
    if (!isDamaged(error)) {
      throw error;
    }
    deleteSqliteFiles(file);
  }
  checkOpens(file);
  return { files: { file, kind: 'standalone' }, kind: 'ready' };
}

/** Sync metadata read from `catalog_meta` inside an inspected index file, if the table exists. */
export interface InspectedCatalogMeta {
  epoch: string;
  changeNumber: number;
  minRetainedChangeNumber: number;
  schemaVersion: number;
}

/** Result of inspecting an index file read-only without applying migrations. */
export interface IndexFileInspection {
  migrations: MigrationCheck;
  meta: InspectedCatalogMeta | null;
}

/**
 * Inspects an index file at `file` read-only: checks SQLite integrity with a fast read, checks
 * its applied migrations against this build, and reads `catalog_meta` if present.
 */
export function inspectIndexFile(file: string): IndexFileInspection {
  const database = openIndexToRead(file);
  try {
    const check = database.prepare('PRAGMA quick_check(1)').get() as
      | { quick_check?: string }
      | undefined;
    if (check?.quick_check !== 'ok') {
      throw new Error(`Catalog file failed integrity check: ${check?.quick_check ?? 'unknown'}.`);
    }
    const migrations = checkIndexMigrations(database);
    const hasMeta = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalog_meta'")
      .get();
    if (!hasMeta) {
      return { meta: null, migrations };
    }
    const row = database
      .prepare(
        `SELECT epoch, change_number AS changeNumber,
          min_retained_change_number AS minRetainedChangeNumber,
          schema_version AS schemaVersion
         FROM catalog_meta WHERE id = 1`,
      )
      .get() as InspectedCatalogMeta | undefined;
    return { meta: row ?? null, migrations };
  } finally {
    database.close();
  }
}

/**
 * Runs a WAL checkpoint on the index file at `file` without opening a writer migration flow.
 */
export function checkpointIndexFile(
  file: string,
  mode: 'PASSIVE' | 'TRUNCATE',
): { busy: number; log: number; checkpointed: number } {
  const database = openIndexForSnapshot(file);
  try {
    return checkpointWal(database, mode);
  } finally {
    database.close();
  }
}

/**
 * Brings an older index file up to date if `migrateOlder` is true, flushes its WAL, switches it
 * to `DELETE` journal mode so it is a self-contained single file, and removes WAL/SHM sidecars
 * ready for an atomic rename swap.
 */
export function prepareIndexForSwap(
  file: string,
  options: { migrateOlder?: boolean; onUpgrading?: () => void } = {},
): void {
  const database = options.migrateOlder
    ? openIndexToWrite(file, { onUpgrading: options.onUpgrading })
    : openIndexForSnapshot(file);
  try {
    switchToDeleteJournal(database);
  } finally {
    database.close();
  }
  deleteSqliteSidecars(file);
}
