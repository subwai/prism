import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import type { LocalItem } from '#photos/host-worker/pinned-originals/folder-plan';
import { isInsideFolder, joinEntryId, LIBRARY_FOLDER_ID } from '@prism/shared';
import { lstat, mkdir, readdir, rename, rm, statfs, utimes } from 'node:fs/promises';
import path from 'node:path';

// What the folder of copies holds on this Mac's disk. Nothing here touches any other folder, but
// for moving in a file this Mac added.

/** What the folder of copies at `folder` holds; nothing if it isn't there yet. */
export async function listLocalItems(folder: string): Promise<LocalItem[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const items: LocalItem[] = [];
  for (const name of names) {
    const info = await lstat(path.join(folder, name)).catch(() => null);
    if (info) {
      items.push({
        kind: info.isDirectory() ? 'folder' : 'file',
        mtimeMs: info.mtimeMs,
        name,
        size: info.size,
      });
    }
  }
  return items;
}

/** Deletes the copies and folders `names` from the folder of copies at `folder`. */
export async function deleteLocalItems(folder: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    await rm(path.join(folder, name), { force: true, recursive: true });
  }
}

/** Makes the folder of copies at `folder`, and those it is in, if they aren't there yet. */
export async function makeLocalFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
}

/**
 * Moves the file at `source`, on the same disk, to `destination` in the folder of copies, with
 * the modified time `modifiedMs` that tells it is up to date.
 */
export async function moveInAsCopy({
  destination,
  modifiedMs,
  source,
}: {
  destination: string;
  modifiedMs: number;
  source: string;
}): Promise<void> {
  await makeLocalFolder(path.dirname(destination));
  // In seconds, as `utimes` takes them, with the fraction kept.
  const modified = modifiedMs / 1000;
  await utimes(source, modified, modified);
  await rename(source, destination);
}

/**
 * Moves the folder of copies at `from` to `to`, as the host renamed it, so its copies needn't be
 * downloaded again. Moves nothing if there is nothing at `from`, or already something at `to`.
 */
export async function moveLocalFolder(from: string, to: string): Promise<boolean> {
  const [source, target] = await Promise.all([
    lstat(from).catch(() => null),
    lstat(to).catch(() => null),
  ]);
  if (!source?.isDirectory() || target) {
    return false;
  }
  await makeLocalFolder(path.dirname(to));
  await rename(from, to);
  return true;
}

/**
 * Deletes every copy and folder in `copiesFolder` that no pin in `pinned` covers, as after a
 * folder is unpinned. It goes down only through the folders that hold a pin, so it reads a few
 * folders, however many copies the pins keep.
 */
export async function deleteCopiesOutside(
  copiesFolder: string,
  pinned: readonly string[],
): Promise<void> {
  if (pinned.includes(LIBRARY_FOLDER_ID)) {
    return;
  }
  async function tidy(folderId: string): Promise<void> {
    const folder = copyPathOf(copiesFolder, folderId);
    for (const item of await listLocalItems(folder)) {
      const id = joinEntryId(folderId, item.name);
      if (pinned.includes(id)) {
        continue;
      }
      const holdsPin = item.kind === 'folder' && pinned.some((pin) => isInsideFolder(pin, id));
      await (holdsPin ? tidy(id) : deleteLocalItems(folder, [item.name]));
    }
  }
  await tidy(LIBRARY_FOLDER_ID);
}

/** How many bytes are free for this app on the disk that holds `folder`. */
export async function freeBytesOnDisk(folder: string): Promise<number> {
  await makeLocalFolder(folder);
  const disk = await statfs(folder);
  return disk.bavail * disk.bsize;
}
