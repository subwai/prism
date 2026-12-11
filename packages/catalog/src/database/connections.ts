import { attachOutbox, type OutboxCheck, prepareOutbox } from '#database/outbox/open';
import { openIndexToRead, openIndexToWrite } from '#database/photo-index/open';
import { openRatingsToRead, openRatingsToWrite } from '#database/ratings/open';
import type { IdSeparator } from '#repositories/queries/library-paths';
import type { DatabaseSync } from 'node:sqlite';

/** The canonical root stored in a standalone per-host catalog, so paths are library-relative. */
export const STANDALONE_ROOT = '/';

/** A standalone per-host catalog stored in one database file (entries + embedded folder ratings). */
export interface StandaloneCatalogFiles {
  kind: 'standalone';
  /** Path to the standalone catalog file (or `':memory:'` in tests). */
  file: string;
  /** When `true`, opened read-only because the file has migrations newer than this build knows. */
  readOnly?: boolean;
  /**
   * The outbox beside the catalog, of this Mac's edits the host's catalog doesn't hold yet, which
   * reads lay over it. A client's host connection has one; Prism Host's own catalog has none.
   */
  outbox?: OutboxFile;
}

/** A host connection's outbox, and what it needs to know of the catalog it lies over. */
export interface OutboxFile {
  /** Where the outbox is; see `outboxFileBeside`. */
  file: string;
  /**
   * The separator the host's catalog joins names with in its folders' paths: that of the system
   * the host runs on. Notes always use `/`; see `library-paths.ts`.
   */
  idSeparator: IdSeparator;
}

/**
 * A catalog connection's outbox: `none` for a catalog without one, `ready` once attached, or
 * `newer` for one a newer build migrated, which is never attached; see `OutboxCheck`.
 */
export type ConnectedOutbox =
  | { kind: 'none' }
  | { kind: 'ready'; idSeparator: IdSeparator }
  | Extract<OutboxCheck, { kind: 'newer' }>;

/**
 * What the app can say of a catalog's outbox: it has none, it is in use, or a newer build wrote it,
 * so the app asks to update Prism to see and send the notes waiting in it.
 */
export type OutboxState =
  | { kind: 'none' }
  | { kind: 'ready' }
  | Extract<OutboxCheck, { kind: 'newer' }>;

/** The files a shared local/SMB catalog keeps: the photo index and the separate ratings file. */
export interface CatalogFiles {
  kind?: 'shared';
  index: string;
  ratings: string;
}

/**
 * Where a catalog lives on disk (or in memory): either the shared `photo-index.db` + `ratings.db`
 * pair for local/SMB libraries, or a single standalone database file for a host connection.
 */
export type CatalogStore = CatalogFiles | StandaloneCatalogFiles;

/** A connection to each of a catalog's files. */
export type CatalogConnections =
  | { kind: 'shared'; index: DatabaseSync; ratings: DatabaseSync }
  | {
      kind: 'standalone';
      index: DatabaseSync;
      readOnly: boolean;
      /** The catalog's outbox, attached to `index` if this build can read it. */
      outbox: ConnectedOutbox;
    };

/** Whether `files` refers to a standalone per-host catalog file. */
export function isStandalone(files: CatalogStore): files is StandaloneCatalogFiles {
  return files.kind === 'standalone';
}

/** Whether `files` must be opened read-only (such as a host catalog from a newer build). */
export function isReadOnly(files: CatalogStore): boolean {
  return files.kind === 'standalone' && files.readOnly === true;
}

/**
 * Whether any of `files` is kept in memory for the session, which only the connection that
 * made it reaches, so the catalog's reader and writer share their connections and a thread.
 */
export function inMemory(files: CatalogStore): boolean {
  if (files.kind === 'standalone') {
    return files.file === ':memory:';
  }
  return files.index === ':memory:' || files.ratings === ':memory:';
}

/** Opens the index and then the ratings file, closing the index if the ratings file fails. */
function openBoth(
  files: CatalogFiles,
  openIndex: (file: string) => DatabaseSync,
  openRatings: (file: string) => DatabaseSync,
): CatalogConnections {
  const index = openIndex(files.index);
  try {
    return { index, kind: 'shared', ratings: openRatings(files.ratings) };
  } catch (error) {
    index.close();
    throw error;
  }
}

/** `index`, a standalone catalog's connection, with the catalog's outbox attached if it has one. */
function withOutbox(
  index: DatabaseSync,
  files: StandaloneCatalogFiles,
): Extract<CatalogConnections, { kind: 'standalone' }> {
  const readOnly = files.readOnly === true;
  if (files.outbox === undefined) {
    return { index, kind: 'standalone', outbox: { kind: 'none' }, readOnly };
  }
  try {
    const check = attachOutbox(index, files.outbox.file);
    const outbox: ConnectedOutbox =
      check.kind === 'current' ? { idSeparator: files.outbox.idSeparator, kind: 'ready' } : check;
    return { index, kind: 'standalone', outbox, readOnly };
  } catch (error) {
    index.close();
    throw error;
  }
}

/**
 * The writer's connections, which bring the files' tables up to date as they open. A catalog's
 * outbox is its own file with its own migrations, so it is brought up to date even when the
 * catalog is open read-only.
 */
export function writerConnections(files: CatalogStore): CatalogConnections {
  if (files.kind === 'standalone') {
    if (files.outbox !== undefined) {
      prepareOutbox(files.outbox.file);
    }
    if (files.readOnly) {
      return withOutbox(openIndexToRead(files.file), files);
    }
    const index = openIndexToWrite(files.file);
    index.exec('PRAGMA wal_autocheckpoint = 10000; PRAGMA cache_size = -65536;');
    return withOutbox(index, files);
  }
  const connections = openBoth(files, openIndexToWrite, openRatingsToWrite);
  // Reading a library writes many rows. A checkpoint copies the write-ahead log back into the
  // database file and waits for the disk, so doing it less often spares most of those waits.
  // A PRAGMA statement changes one of SQLite's settings for the connection.
  connections.index.exec('PRAGMA wal_autocheckpoint = 10000; PRAGMA cache_size = -65536;');
  return connections;
}

/** The reader's connections, which only read, and never wait for the writer's. */
export function readerConnections(files: CatalogStore): CatalogConnections {
  if (files.kind === 'standalone') {
    return { ...withOutbox(openIndexToRead(files.file), files), readOnly: true };
  }
  return openBoth(files, openIndexToRead, openRatingsToRead);
}

export function closeConnections(connections: CatalogConnections): void {
  switch (connections.kind) {
    case 'shared': {
      connections.index.close();
      connections.ratings.close();
      break;
    }
    case 'standalone': {
      connections.index.close();
      break;
    }
    default: {
      connections satisfies never;
    }
  }
}
