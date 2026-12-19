import { INDEX_FILE_NAME, RATINGS_FILE_NAME } from '@prism/catalog';
import { app } from 'electron';
import path from 'node:path';

const HOST_CATALOGS_DIRECTORY = 'host-catalogs';
const UNSAFE_FILENAME_CHARS = /[^a-zA-Z0-9._-]/gu;

function safeCatalogSegment(value: string): string {
  const sanitized = value.replaceAll(UNSAFE_FILENAME_CHARS, '_');
  if (sanitized.length === 0 || sanitized === '.' || sanitized === '..') {
    throw new Error('Invalid host or library identifier for catalog file.');
  }
  return sanitized;
}

/** Where every library worker keeps what it read from photos, shared between them. */
export function photoIndexFile(): string {
  return path.join(app.getPath('userData'), INDEX_FILE_NAME);
}

/**
 * Where every library worker keeps the ratings of folders, as photos and videos keep theirs in
 * their own files. Unlike the index, it is no cache.
 */
export function ratingsFile(): string {
  return path.join(app.getPath('userData'), RATINGS_FILE_NAME);
}

/** Standalone per-host catalog file beside the shared local catalog (`<userData>/host-catalogs/`). */
export function hostCatalogFile(hostId: string, libraryId: string): string {
  return path.join(
    app.getPath('userData'),
    HOST_CATALOGS_DIRECTORY,
    `${safeCatalogSegment(hostId)}-${safeCatalogSegment(libraryId)}.db`,
  );
}
