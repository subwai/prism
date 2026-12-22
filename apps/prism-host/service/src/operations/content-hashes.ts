import type { HostDatabase } from '#database/open';
import type { ChangedByteRange, SeenFile } from '#operations/pending-change';
import {
  type FileContentsWithPatch,
  readFileContents,
  readFileContentsWithPatch,
  readUpdatedFileBlocks,
} from '#operations/read-file-contents';
import {
  findFileContents,
  type KeptFileContents,
  saveFileContents,
} from '#repositories/file-contents';
import type { PhotoLibrary } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { BlockHashTable } from '@prism/sync';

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
 * The kept content hash and optional 4 MiB block table of `path` while it still matches `file`,
 * or `null` if it was never read whole or changed since.
 */
export function findKeptFileContents(
  { db }: ContentSources,
  options: { file: SeenFile; path: string },
): KeptFileContents | null {
  const kept = findFileContents(db, options.path);
  const isCurrent =
    kept?.sizeBytes === options.file.sizeBytes && kept.modifiedMs === options.file.modifiedTimeMs;
  return isCurrent ? kept : null;
}

/** The content hash kept of the file at `path` while it still matches `file`, or `null`. */
export function findKeptContentHash(
  sources: ContentSources,
  options: { file: SeenFile; path: string },
): string | null {
  return findKeptFileContents(sources, options)?.contentHash ?? null;
}

/**
 * The kept or freshly read contents of `path` as `file` says it is, or `null` if the file
 * changed since. Runs through the library's scheduler at background priority.
 */
export async function readKeptFileContents(
  sources: ContentSources,
  options: { file: SeenFile; path: string },
): Promise<KeptFileContents | null> {
  const kept = findKeptFileContents(sources, options);
  if (kept) {
    return kept;
  }
  const contents = await runHashJob(sources, options.path, (signal) =>
    readFileContents({
      expected: options.file,
      file: fileOfEntry(sources.library.root, options.path),
      signal,
    }),
  );
  if (!contents) {
    return null;
  }
  saveFileContents(sources.db, options.path, contents);
  return contents;
}

/** The content hash of `path` as `file` says it is: kept, or read whole and kept. */
export async function readContentHash(
  sources: ContentSources,
  options: { file: SeenFile; path: string },
): Promise<string | null> {
  return (await readKeptFileContents(sources, options))?.contentHash ?? null;
}

/**
 * Reads `path` to build a `FilePatch` for `spans` and update its kept contents. When `beforeTable`
 * is given, reads only the affected 4 MiB blocks instead of the whole file.
 */
export async function readPatchedFileContents(
  sources: ContentSources,
  options: {
    beforeTable: BlockHashTable | null;
    file: SeenFile;
    path: string;
    sizeBeforeBytes: number;
    spans: readonly ChangedByteRange[];
  },
): Promise<FileContentsWithPatch | null> {
  const fullPath = fileOfEntry(sources.library.root, options.path);
  const result = await runHashJob(sources, options.path, (signal) =>
    options.beforeTable
      ? readUpdatedFileBlocks({
          beforeTable: options.beforeTable,
          expected: options.file,
          file: fullPath,
          signal,
          spans: options.spans,
        })
      : readFileContentsWithPatch({
          expected: options.file,
          file: fullPath,
          signal,
          sizeBeforeBytes: options.sizeBeforeBytes,
          spans: options.spans,
        }),
  );
  if (!result) {
    return null;
  }
  saveFileContents(sources.db, options.path, result.contents);
  return result;
}

function runHashJob<Value>(
  sources: ContentSources,
  key: string,
  work: (signal: AbortSignal) => Promise<Value>,
): Promise<Value> {
  return sources.library.scheduler.run(
    'hash',
    key,
    () => 'background',
    (schedulerSignal) => work(AbortSignal.any([sources.signal, schedulerSignal])),
  );
}
