import { removeFromLibrary } from '#mirror/files/kept-files';
import type { Mirror } from '#mirror/mirror';
import { SYSTEM_NAMES } from '#mirror/mirror-folder';
import { isIgnored, PRISM_TRASH } from '@prism/media';
import { debug, errorMessage, joinEntryId, LIBRARY_FOLDER_ID } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import {
  GonePathsResponseSchema,
  LibraryPathSchema,
  MAX_PATHS_PER_GONE_CHECK,
  OPERATION_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';
import { readdir } from 'node:fs/promises';
import { is } from 'valibot';

// Files and folders the mirror holds and the primary no longer does, which the log didn't tell it
// of: they were deleted while the primary was off, or in entries this mirror never got.

const log = debug('host:mirror');

interface Primary {
  client: SyncTransportClient;
  signal: AbortSignal;
}

/** A file or folder in the mirror's copy. */
interface CopiedEntry {
  isFolder: boolean;
  path: string;
}

export type LeftoverCount =
  | {
      /** Total files that would be removed, including files inside leftover folders. */
      fileCount: number;
      kind: 'counted';
      /**
       * Top-level leftover file and folder paths when at most `maxCollectedPaths` were found, or
       * `null` once past that cap so memory stays bounded.
       */
      paths: readonly string[] | null;
    }
  /** The folder at `path` would go, but can't be read, so nobody knows how many files that is. */
  | { kind: 'unreadable-folder'; path: string };

type FolderFileCount =
  | { fileCount: number; kind: 'counted' }
  | { kind: 'unreadable-folder'; path: string };

/**
 * Counts how many files are left over in the mirror's copy, including every file inside a leftover
 * folder. Also collects up to `maxCollectedPaths` top-level leftover paths so removal can skip a
 * second walk of the library when the leftovers fit within that memory bound.
 */
export async function countLeftoverFiles(
  mirror: Mirror,
  options: Primary & {
    /** Maximum leftover paths to keep in memory before falling back to a streaming second pass. */
    maxCollectedPaths: number;
  },
): Promise<LeftoverCount> {
  const { maxCollectedPaths } = options;
  let fileCount = 0;
  let paths: string[] | null = [];
  for await (const leftovers of findLeftovers(mirror, options)) {
    for (const { isFolder, path } of leftovers) {
      if (paths !== null) {
        if (paths.length < maxCollectedPaths) {
          paths.push(path);
        } else {
          // Drop the collected list once past the cap so memory stays bounded on large deletes.
          paths = null;
        }
      }
      if (!isFolder) {
        fileCount += 1;
        continue;
      }
      const inside = await countFilesInside(mirror, path, options.signal);
      if (inside.kind === 'unreadable-folder') {
        return inside;
      }
      fileCount += inside.fileCount;
    }
  }
  return { fileCount, kind: 'counted', paths };
}

/** Moves each collected leftover path out of the library without walking it again. */
export async function removeLeftoverPaths(
  mirror: Mirror,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  for (const path of paths) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- one file or folder at a time is easy on the disk
    await removeFromLibrary(mirror, path);
  }
}

/**
 * Streams leftovers from the library and takes them out; used when there were more leftovers than
 * the memory cap allowed collecting during counting.
 */
export async function removeLeftovers(mirror: Mirror, primary: Primary): Promise<void> {
  for await (const leftovers of findLeftovers(mirror, primary)) {
    await removeLeftoverPaths(
      mirror,
      leftovers.map(({ path }) => path),
      primary.signal,
    );
  }
}

/**
 * Walks the mirror's copy and asks the primary which of it is gone there, a batch at a time. It
 * doesn't look inside a folder that is gone.
 */
async function* findLeftovers(mirror: Mirror, primary: Primary): AsyncGenerator<CopiedEntry[]> {
  const foldersToList = [LIBRARY_FOLDER_ID];
  while (foldersToList.length > 0) {
    const batch: CopiedEntry[] = [];
    while (batch.length < MAX_PATHS_PER_GONE_CHECK) {
      const folder = foldersToList.pop();
      if (folder === undefined) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- one folder at a time is easy on the disk
      for (const entry of await listFolder(mirror, folder)) {
        batch.push(entry);
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- what it answers says which folders come next
    const gone = await askWhichAreGone(primary, batch);
    for (const { isFolder, path } of batch) {
      if (isFolder && !gone.has(path)) {
        foldersToList.push(path);
      }
    }
    yield batch.filter(({ path }) => gone.has(path));
  }
}

async function askWhichAreGone(
  { client, signal }: Primary,
  entries: readonly CopiedEntry[],
): Promise<Set<string>> {
  const gone = new Set<string>();
  for (let start = 0; start < entries.length; start += MAX_PATHS_PER_GONE_CHECK) {
    const page = entries.slice(start, start + MAX_PATHS_PER_GONE_CHECK);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time is easy on the primary
    const { body } = await client.requestJson({
      body: { paths: page.map(({ path }) => path) },
      method: 'POST',
      path: OPERATION_API_PATHS.gonePaths,
      schema: GonePathsResponseSchema,
      signal,
    });
    for (const path of body.gone) {
      gone.add(path);
    }
  }
  return gone;
}

async function countFilesInside(
  mirror: Mirror,
  folder: string,
  signal: AbortSignal,
): Promise<FolderFileCount> {
  let fileCount = 0;
  const foldersToList = [folder];
  for (let next = foldersToList.pop(); next !== undefined; next = foldersToList.pop()) {
    signal.throwIfAborted();
    let entries: CopiedEntry[];
    try {
      // oxlint-disable-next-line no-await-in-loop -- one folder at a time keeps memory bounded
      entries = await readFolder(mirror, next);
    } catch (error) {
      log('couldn’t count the files in %s: %s', next, errorMessage(error));
      return { kind: 'unreadable-folder', path: next };
    }
    for (const { isFolder, path } of entries) {
      if (isFolder) {
        foldersToList.push(path);
      } else {
        fileCount += 1;
      }
    }
  }
  return { fileCount, kind: 'counted' };
}

/** What `readFolder` finds, or nothing if the folder can't be read. */
async function listFolder(mirror: Mirror, folder: string): Promise<CopiedEntry[]> {
  try {
    return await readFolder(mirror, folder);
  } catch (error) {
    // One folder that can't be read mustn't stop the mirror; what it holds stays.
    log('couldn’t list %s: %s', folder, errorMessage(error));
    return [];
  }
}

/**
 * The files and folders in a folder of the mirror's copy, without the names no library shows, such
 * as the mirror's own folder. Prism's Trash is one of those too, but the mirror copies what the
 * log moves there. What the system keeps at the top of a disk isn't the library's either.
 */
async function readFolder(mirror: Mirror, folder: string): Promise<CopiedEntry[]> {
  const found = await readdir(fileOfEntry(mirror.folder, folder), { withFileTypes: true });
  return found
    .filter((entry) => entry.isFile() || entry.isDirectory())
    .filter(({ name }) => name === PRISM_TRASH || !isIgnored(name))
    .filter(({ name }) => folder !== LIBRARY_FOLDER_ID || !SYSTEM_NAMES.has(name))
    .map((entry) => ({ isFolder: entry.isDirectory(), path: joinEntryId(folder, entry.name) }))
    .filter(({ path }) => is(LibraryPathSchema, path));
}
