import type { HostDatabase } from '#database/open';
import type { SeenFile } from '#operations/pending-change';
import { readFileContents } from '#operations/read-file-contents';
import { findFileContents, saveFileContents } from '#repositories/file-contents';
import { fileOfEntry } from '@prism/shared/entry-files';

/** Where content hashes come from: what was kept of each file, and the library's files. */
export interface ContentSources {
  db: HostDatabase;
  /** The library's root folder. */
  root: string;
  /** Aborts when the host stops, ending a read of a large file at once. */
  signal: AbortSignal;
}

/**
 * The content hash kept of the file at `path` while it is still as `file` says, or `null` if
 * none is: it was never read whole, or it changed since.
 */
export function findKeptContentHash(
  { db }: ContentSources,
  options: { file: SeenFile; path: string },
): string | null {
  const kept = findFileContents(db, options.path);
  const isCurrent =
    kept?.sizeBytes === options.file.sizeBytes && kept.modifiedMs === options.file.modifiedTimeMs;
  return isCurrent ? kept.contentHash : null;
}

/**
 * The content hash of the file at `path` as `file` says it is: the one kept, or else read from
 * the file whole and kept. `null` if the file isn't like that any more.
 */
export async function readContentHash(
  sources: ContentSources,
  options: { file: SeenFile; path: string },
): Promise<string | null> {
  const kept = findKeptContentHash(sources, options);
  if (kept) {
    return kept;
  }
  const contents = await readFileContents({
    expected: options.file,
    file: fileOfEntry(sources.root, options.path),
    signal: sources.signal,
  });
  if (!contents) {
    return null;
  }
  saveFileContents(sources.db, options.path, contents);
  return contents.contentHash;
}
