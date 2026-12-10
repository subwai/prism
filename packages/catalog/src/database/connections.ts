import { openIndexToRead, openIndexToWrite } from '#database/photo-index/open';
import { openRatingsToRead, openRatingsToWrite } from '#database/ratings/open';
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
}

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
  | { kind: 'standalone'; index: DatabaseSync; readOnly: boolean };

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

/** The writer's connections, which bring the files' tables up to date as they open. */
export function writerConnections(files: CatalogStore): CatalogConnections {
  if (files.kind === 'standalone') {
    if (files.readOnly) {
      return { index: openIndexToRead(files.file), kind: 'standalone', readOnly: true };
    }
    const index = openIndexToWrite(files.file);
    index.exec('PRAGMA wal_autocheckpoint = 10000; PRAGMA cache_size = -65536;');
    return { index, kind: 'standalone', readOnly: false };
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
    return { index: openIndexToRead(files.file), kind: 'standalone', readOnly: true };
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
