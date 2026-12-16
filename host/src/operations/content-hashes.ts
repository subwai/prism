import type { HostDatabase } from '#database/open';
import type { SeenFile } from '#operations/pending-change';
import { readFileContents } from '#operations/read-file-contents';
import { findFileContents, saveFileContents } from '#repositories/file-contents';
import type { PhotoLibrary } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';

/** The library's files, and the scheduler that orders every read of them. */
export type LibraryFiles = Pick<PhotoLibrary, 'root' | 'scheduler'>;

/** Where content hashes come from: what was kept of each file, and the library's files. */
export interface ContentSources {
  db: HostDatabase;
  library: LibraryFiles;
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
 *
 * A whole-file read is a background job of the library's scheduler, one at a time: it waits for
 * thumbnails and details a device wants now, pauses with other background work, and while the
 * library is offline waits and starts again once it is back.
 */
export async function readContentHash(
  sources: ContentSources,
  options: { file: SeenFile; path: string },
): Promise<string | null> {
  const kept = findKeptContentHash(sources, options);
  if (kept) {
    return kept;
  }
  const { library } = sources;
  const contents = await library.scheduler.run(
    'hash',
    options.path,
    () => 'background',
    (schedulerSignal) =>
      readFileContents({
        expected: options.file,
        file: fileOfEntry(library.root, options.path),
        signal: AbortSignal.any([sources.signal, schedulerSignal]),
      }),
  );
  if (!contents) {
    return null;
  }
  saveFileContents(sources.db, options.path, contents);
  return contents.contentHash;
}
