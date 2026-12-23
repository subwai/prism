import { isDirectoryPath } from '#disk/is-directory-path';
import {
  type BrowseHostFoldersOptions,
  getFsErrorCode,
  isWithinAllowedRoots,
  validateHostDiskPath,
} from '#disk/path-safety';
import { listDrives, listPersonalFolders, type StartingPlace } from '#disk/starting-places';
import { runAFewAtATime } from '@prism/shared';
import type { HostDiskEntry, HostFolderBrowseResponse } from '@prism/sync';
import { opendir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Matches `HostFolderBrowseResponseSchema`'s upper bound on returned folder entries. */
const MAX_BROWSE_ENTRIES = 16_384;
/** Stop probing a child folder after this many entries so 100k-file flat folders stay instant. */
const MAX_SUBFOLDER_PROBE_ENTRIES = 2000;
/** Number of subfolder probes run in parallel while building a browse response. */
const PROBE_CONCURRENCY = 8;
/** Folders in a Mac's home that macOS asks the user about before an app may look inside. */
const MAC_GUARDED_FOLDERS = new Set(['Desktop', 'Documents', 'Downloads']);

export type BrowseFoldersResult =
  | { kind: 'ok'; response: HostFolderBrowseResponse }
  | { kind: 'error'; message: string; status: number };

async function mapConcurrently<Item, Output>(
  items: readonly Item[],
  limit: number,
  mapper: (item: Item) => Promise<Output>,
): Promise<Output[]> {
  const results = Array.from<Output>({ length: items.length });
  let nextIndex = 0;
  await runAFewAtATime({
    limit,
    run: async (index) => {
      const item = items[index];
      if (item !== undefined) {
        results[index] = await mapper(item);
      }
    },
    takeNext: () => {
      if (nextIndex >= items.length) {
        return null;
      }
      const current = nextIndex;
      nextIndex += 1;
      return current;
    },
  });
  return results;
}

function isGuardedByMacOS(folderPath: string): boolean {
  return (
    process.platform === 'darwin' &&
    path.dirname(folderPath) === homedir() &&
    MAC_GUARDED_FOLDERS.has(path.basename(folderPath))
  );
}

/**
 * Peeks into `folderPath` and returns as soon as the first subdirectory is found so folders with
 * tens of thousands of photos never stall the host folder picker.
 */
async function probeFolderEntry(folderPath: string, name: string): Promise<HostDiskEntry> {
  if (isGuardedByMacOS(folderPath)) {
    // Peeking would have macOS ask about each of them as soon as the home folder is listed, and
    // the peek would wait for the answer. It asks when the user opens one instead.
    return { hasSubfolders: true, name, path: folderPath, readable: true };
  }
  let dir;
  try {
    dir = await opendir(folderPath);
  } catch {
    return { hasSubfolders: false, name, path: folderPath, readable: false };
  }

  let hasSubfolders = false;
  try {
    let checked = 0;
    for await (const child of dir) {
      checked += 1;
      if (child.isDirectory()) {
        hasSubfolders = true;
        break;
      }
      if (child.isSymbolicLink() && (await isDirectoryPath(path.join(folderPath, child.name)))) {
        hasSubfolders = true;
        break;
      }
      if (checked >= MAX_SUBFOLDER_PROBE_ENTRIES) {
        break;
      }
    }
  } catch {
    return { hasSubfolders: false, name, path: folderPath, readable: false };
  } finally {
    await dir.close().catch(() => null);
  }

  return { hasSubfolders, name, path: folderPath, readable: true };
}

async function listRootEntries(allowedRoots?: readonly string[]): Promise<HostDiskEntry[]> {
  let candidates: StartingPlace[];
  if (allowedRoots && allowedRoots.length > 0) {
    candidates = [];
    for (const root of allowedRoots) {
      const resolved = path.resolve(root);
      if (await isDirectoryPath(resolved)) {
        candidates.push({ name: path.basename(resolved) || resolved, path: resolved });
      }
    }
  } else {
    candidates = [...(await listPersonalFolders()), ...(await listDrives())];
  }

  return mapConcurrently(candidates, PROBE_CONCURRENCY, async ({ isDrive, name, path: place }) => ({
    ...(await probeFolderEntry(place, name)),
    ...(isDrive && { isDrive }),
  }));
}

function computeParentPath(
  currentPath: string,
  allowedRoots: readonly string[] | undefined,
): string | null {
  if (allowedRoots && allowedRoots.length > 0) {
    const normalizedRoots = allowedRoots.map((root) => path.resolve(root));
    if (normalizedRoots.includes(currentPath)) {
      return null;
    }
  }
  const parent = path.dirname(currentPath);
  return parent === currentPath ? null : parent;
}

/**
 * Safely lists the places to start from (when `requestedPath` is `null`): the user's own folders
 * and the disks, or only the allowed roots if there are any. Otherwise lists the subdirectories of an
 * absolute folder on the host's own disk so an owner can pick the library folder from the app.
 */
export async function browseHostFolders(
  requestedPath: string | null,
  options: BrowseHostFoldersOptions = {},
): Promise<BrowseFoldersResult> {
  if (requestedPath === null) {
    const entries = await listRootEntries(options.allowedRoots);
    return {
      kind: 'ok',
      response: { currentPath: null, entries, parentPath: null },
    };
  }

  const validated = validateHostDiskPath(requestedPath);
  if (validated.kind !== 'ok') {
    return { kind: 'error', message: validated.reason, status: 400 };
  }
  const { normalizedPath } = validated;

  if (!(await isWithinAllowedRoots(normalizedPath, options.allowedRoots))) {
    return {
      kind: 'error',
      message: 'Requested folder is outside the allowed host roots.',
      status: 403,
    };
  }

  let dirStat;
  try {
    dirStat = await stat(normalizedPath);
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'error', message: 'Folder does not exist on the host.', status: 404 };
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { kind: 'error', message: 'Permission denied reading folder.', status: 403 };
    }
    return { kind: 'error', message: 'Could not inspect folder on the host.', status: 500 };
  }

  if (!dirStat.isDirectory()) {
    return { kind: 'error', message: 'Requested path is not a folder.', status: 400 };
  }

  let dirEntries;
  try {
    dirEntries = await readdir(normalizedPath, { withFileTypes: true });
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      return { kind: 'error', message: 'Permission denied listing folder.', status: 403 };
    }
    return { kind: 'error', message: 'Could not list folder contents.', status: 500 };
  }

  const subfolders: { name: string; path: string }[] = [];
  for (const entry of dirEntries) {
    const childPath = path.join(normalizedPath, entry.name);
    if (entry.isDirectory()) {
      subfolders.push({ name: entry.name, path: childPath });
    } else if (entry.isSymbolicLink() && (await isDirectoryPath(childPath))) {
      subfolders.push({ name: entry.name, path: childPath });
    }
  }

  subfolders.sort((left, right) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
  );
  const capped = subfolders.slice(0, MAX_BROWSE_ENTRIES);
  const entries = await mapConcurrently(capped, PROBE_CONCURRENCY, (folder) =>
    probeFolderEntry(folder.path, folder.name),
  );

  return {
    kind: 'ok',
    response: {
      currentPath: normalizedPath,
      entries,
      parentPath: computeParentPath(normalizedPath, options.allowedRoots),
    },
  };
}
