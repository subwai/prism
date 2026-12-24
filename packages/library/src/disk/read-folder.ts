import { lstatExactly, statExactly } from '#disk/exact-stats';
import type { FolderTimes } from '@prism/catalog';
import { type DirectoryEntry, listDirectory } from '@prism/fs-native';
import {
  type FileStats,
  INDEX_CONCURRENCY,
  inodeOf,
  isIgnored,
  listable,
  mediaKind,
} from '@prism/media';
import {
  errorMessage,
  joinEntryId,
  type PhotoEntry,
  type PhotoMetadata,
  type ReadError,
} from '@prism/shared';
import { entryIdOfRelativePath, fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import pLimit from 'p-limit';

// `stat` reads what the disk records of a file: its size, its times and its number on the disk.
// `lstat` does the same as `stat`, but for a link itself rather than what it points to.
// A file's inode is its number on its disk, which a rename or move keeps.

// Names SMB can't look up: over SMB on macOS, a name that ends in a dot or a space is listed
// in its folder, but looking at it by its path says nothing is there. Such an entry never has
// its size and times, and such a folder never has folder times and can't be read. The read below
// doesn't count that against its folder, `isUnchanged` judges such a folder by its parent, and
// `hasChanged` keeps what the catalog had of such an entry.

// Metadata is read this many files at a time.
const STAT_BATCH = 64;

/**
 * Limits the file calls of every folder being read to the threads kept for them. The rest wait here
 * instead of in the queue of libuv, the library Node runs file calls on, where they would get ahead
 * of the calls that find thumbnails; see `INDEX_CONCURRENCY`.
 */
const fileCalls = pLimit(INDEX_CONCURRENCY);

/**
 * What a folder reader yields: an entry, an entry that could not be read, or, last, the folder's
 * times.
 */
export type FolderReadPart =
  | { kind: 'entry'; entry: PhotoEntry }
  | { kind: 'error'; error: ReadError }
  | { kind: 'folder-times'; times: FolderTimes };

/** Options passed to a folder reader when reading one folder from disk. */
export interface ReadFolderOptions {
  /** Stops the read if the library closes. */
  signal: AbortSignal;
  /** Finds the folder on disk and checks it stays inside the library root. */
  resolve: (id: string) => Promise<string>;
}

/** Reads the direct entries of one folder from disk, ending with its folder times. */
export type FolderReader = (
  root: string,
  directoryId: string,
  options: ReadFolderOptions,
) => AsyncGenerator<FolderReadPart, void>;

/**
 * Which folder reader a library uses:
 * - `'node'`: Node's `readdir` and `stat` (default, suited to desktop SMB shares).
 * - `'native'`: `@prism/fs-native`'s `listDirectory`, which reads sizes, modified times and exact
 *   file IDs in one batched folder call on Windows without opening each file.
 * - A custom `FolderReader` function.
 */
export type DirectoryReaderOption = 'node' | 'native' | FolderReader;

/** What an entry named `name` is, as a read of its folder or `stat` describes it. */
export function entryKindOf(
  name: string,
  node: { isDirectory: () => boolean; isFile: () => boolean },
): PhotoEntry['kind'] {
  if (node.isDirectory()) {
    return 'directory';
  }
  return (node.isFile() && mediaKind(name)) || 'file';
}

/** A file's size and times, as the catalog keeps them. */
export function metadataOf(info: FileStats): PhotoMetadata {
  return {
    accessedMs: info.atimeMs,
    createdMs: info.birthtimeMs,
    inode: inodeOf(info),
    modifiedMs: info.mtimeMs,
    size: info.size,
  };
}

/** What a native directory entry is, matching `entryKindOf`. */
function nativeEntryKindOf(name: string, kind: DirectoryEntry['kind']): PhotoEntry['kind'] {
  switch (kind) {
    case 'directory': {
      return 'directory';
    }
    case 'file': {
      return mediaKind(name) ?? 'file';
    }
    default: {
      return 'file';
    }
  }
}

/**
 * A native directory entry's size, modified time and exact file ID, as the catalog keeps them.
 * `listDirectory` avoids per-file `stat` opens, so it does not read access or birth times; those
 * stay `0`, matching the catalog's fallback when they are absent.
 */
function nativeMetadataOf(entry: DirectoryEntry): PhotoMetadata {
  return {
    accessedMs: 0,
    createdMs: 0,
    inode: entry.fileId ?? '0',
    modifiedMs: entry.mtimeMs,
    size: entry.size,
  };
}

/**
 * The times of the folder at `directory` as it is on disk now; see `FolderTimes`. A link has its
 * own.
 */
async function readFolderTimesAt(directory: string): Promise<FolderTimes> {
  const info = await fileCalls(() => lstatExactly(directory));
  return { changedMs: info.ctimeMs, inode: inodeOf(info), modifiedMs: info.mtimeMs };
}

/**
 * The times of the folder `directoryId`, one the catalog read inside `root`, as it is on disk
 * now. It is found by its path without resolving links: looking at its own times reads nothing
 * inside it, and a folder that became a link has different times.
 */
export function readFolderTimes(root: string, directoryId: string): Promise<FolderTimes> {
  return readFolderTimesAt(fileOfEntry(root, directoryId));
}

/**
 * Reads the entries directly inside `directoryId` from the disk, with their files' metadata.
 * - `resolve` finds the folder on disk. Entry IDs are relative to the canonical `root`.
 * - Last comes the folder's times from when the read began. The catalog keeps it to tell later
 *   whether the folder changed since; see `FolderTimes`. It is left out if any look at an entry
 *   failed, apart from entries that turned out not to be there.
 */
export async function* readFolder(
  root: string,
  directoryId: string,
  { signal, resolve }: ReadFolderOptions,
): AsyncGenerator<FolderReadPart, void> {
  const directory = await fileCalls(() => resolve(directoryId));
  const base = entryIdOfRelativePath(path.relative(root, directory));
  // Taken before the folder's contents are read, so a change during the read leaves the folder to
  // the next read.
  const times = await readFolderTimesAt(directory);
  let failed = false;
  const contents = listable(await fileCalls(() => readdir(directory, { withFileTypes: true })));
  for (let start = 0; start < contents.length; start += STAT_BATCH) {
    const chunk = contents.slice(start, start + STAT_BATCH);
    const infos = await Promise.allSettled(
      chunk.map((dirent) => fileCalls(() => statExactly(path.join(directory, dirent.name)))),
    );
    for (const [offset, dirent] of chunk.entries()) {
      signal.throwIfAborted();
      const entry: PhotoEntry = {
        id: joinEntryId(base, dirent.name),
        kind: entryKindOf(dirent.name, dirent),
        name: dirent.name,
        parentId: directoryId,
      };
      const info = infos[offset];
      if (info?.status === 'fulfilled') {
        entry.metadata = metadataOf(info.value);
      } else if (info) {
        // A name SMB can't look up says nothing is there (see "Names SMB can't look up" above). An
        // entry that really went away changed the folder's times, and the folder times were taken
        // before its contents were read. So only failures that can last leave the folder without
        // folder times.
        failed ||= !isNotFoundOrNotAFolder(info.reason);
        // IDs are paths relative to the root, so they say where an entry that fails is.
        yield {
          error: { entryId: entry.id, message: errorMessage(info.reason), path: entry.id },
          kind: 'error',
        };
      }
      yield { entry, kind: 'entry' };
    }
  }
  if (!failed) {
    yield { kind: 'folder-times', times };
  }
}

/**
 * Reads the entries directly inside `directoryId` through `@prism/fs-native`'s `listDirectory`,
 * making no per-entry `stat` calls.
 * - On Windows local disks, `listDirectory` reads every child's kind, size, modified time and
 *   exact 64- or 128-bit file ID in 64 KiB batches from one directory handle (one call per folder
 *   instead of opening millions of files for antivirus to inspect).
 * - Skips symbolic links, ignored OS metadata files, Prism's Trash and the library ID file, and
 *   keeps each name once, matching `readFolder`.
 * - Last comes the folder's own times from before listing, so a change during the read leaves the
 *   folder to the next read.
 */
export async function* readFolderNative(
  root: string,
  directoryId: string,
  { signal, resolve }: ReadFolderOptions,
): AsyncGenerator<FolderReadPart, void> {
  const directory = await fileCalls(() => resolve(directoryId));
  const base = entryIdOfRelativePath(path.relative(root, directory));
  // Taken before the folder's contents are read, so a change during the read leaves the folder to
  // the next read.
  const times = await readFolderTimesAt(directory);
  signal.throwIfAborted();
  const listed = await fileCalls(() => listDirectory(directory));
  const seen = new Set<string>();
  for (const item of listed) {
    signal.throwIfAborted();
    if (seen.has(item.name)) {
      continue;
    }
    seen.add(item.name);
    if (item.kind === 'symlink' || isIgnored(item.name)) {
      continue;
    }
    const entry: PhotoEntry = {
      id: joinEntryId(base, item.name),
      kind: nativeEntryKindOf(item.name, item.kind),
      metadata: nativeMetadataOf(item),
      name: item.name,
      parentId: directoryId,
    };
    yield { entry, kind: 'entry' };
  }
  yield { kind: 'folder-times', times };
}
