import { type FileMove, moveWithSidecar } from '#disk/move-with-sidecar';
import { MANIFEST, readManifest, saveManifest } from '#disk/trash/batch-manifest';
import { isIgnored, mediaKind, PRISM_TRASH } from '@prism/media';
import { errorMessage, type PrismTrashBatchInfo, type TrashCounts } from '@prism/shared';
import { isNameTaken, isNotAllowed, isNotFound, isReadOnly } from '@prism/shared/fs-errors';
import {
  access,
  constants,
  lstat,
  mkdir,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
} from 'node:fs/promises';
import path from 'node:path';

// `stat` reads what the disk records of a file: its size, its times and its number on the disk.
// `lstat` does the same as `stat`, but for a link itself rather than what it points to.
// `dev` is the number of the disk a file is on, which tells whether two paths are on one disk.

/**
 * The top of the volume `file` is on, where Prism keeps its Trash for a library with no ID file:
 * the share of a UNC path (Windows' way of naming a network share) on Windows, and elsewhere the
 * highest folder above it on the same device, its mount point.
 */
export async function volumeTopOf(file: string): Promise<string> {
  if (process.platform === 'win32') {
    return path.parse(file).root;
  }
  const { dev } = await stat(file);
  // From `file` itself, which is the top when it is a folder a share is mounted at.
  let top = file;
  for (let dir = path.dirname(top); dir !== top; dir = path.dirname(dir)) {
    const info = await stat(dir).catch(() => null);
    if (info?.dev !== dev) {
      break;
    }
    top = dir;
  }
  return top;
}

/** A batch's name: when its run began, sortable, and safe on every filesystem. */
export function batchName(date: Date): string {
  return `${date.toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
}

/** Whether `dir` holds nothing but folders that hold nothing, at any depth, and `ignoring`. */
async function holdsOnlyEmptyFolders(dir: string, ignoring?: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ignoring) {
      continue;
    }
    if (!entry.isDirectory() || !(await holdsOnlyEmptyFolders(path.join(dir, entry.name)))) {
      return false;
    }
  }
  return true;
}

/**
 * Takes away the batch at `dir` once nothing is left in it but its manifest and empty folders,
 * and the Trash too once it holds no batch. A batch that still holds anything keeps its
 * manifest, which says where everything came from.
 */
export async function dropEmptyBatch(dir: string) {
  if (await holdsOnlyEmptyFolders(dir, MANIFEST)) {
    await rm(dir, { recursive: true });
    await rmdir(path.dirname(dir)).catch(() => null);
  }
}

/** Deletes the batch at `dir` for good, and the Trash too once it holds no batch. */
export async function deleteBatchForGood(dir: string): Promise<void> {
  await rm(dir, { force: true, recursive: true });
  await rmdir(path.dirname(dir)).catch(() => null);
}

/** Deletes Prism's Trash at `trash` for good, with every batch in it. */
export async function deletePrismTrash(trash: string): Promise<void> {
  await rm(trash, { force: true, recursive: true });
}

/**
 * Moves `item` back out of a batch, with a photo's `sidecar`, without replacing an existing entry,
 * drops it from the manifest, and takes the batch away once it is empty. If the sidecar can't go
 * back, neither does the photo.
 */
export async function restoreFromBatch(
  batch: string,
  item: FileMove,
  sidecar: FileMove | null = null,
) {
  await moveWithSidecar(item, sidecar);
  const manifest = await readManifest(batch).catch(() => null);
  if (manifest) {
    const at = path.relative(batch, item.from);
    await saveManifest(batch, {
      ...manifest,
      items: manifest.items.filter((listed) => listed.at !== at),
    });
  }
  await dropEmptyBatch(batch);
}

/**
 * Where a Prism's Trash is: `trash`, its folder, holds batches whose items keep their paths from
 * `top`.
 */
export interface PrismTrashFolder {
  top: string;
  trash: string;
}

/**
 * Prism's Trash at the top of the volume `library` is on, as a share with no library ID file
 * keeps it, whether or not it exists.
 */
export async function shareTopTrashOf(library: string): Promise<PrismTrashFolder> {
  const top = await realpath(await volumeTopOf(library));
  return { top, trash: path.join(top, PRISM_TRASH) };
}

/**
 * Prism's Trash inside the library at `root`, a real path, as a host and a share with a library
 * ID file keep it, whether or not it exists. Its batches hold items by their entry IDs.
 */
export function libraryTrashOf(root: string): PrismTrashFolder {
  return { top: root, trash: path.join(root, PRISM_TRASH) };
}

/**
 * Claims a batch folder in `trash` named `name`, or `name-2`, `name-3`, … if that is taken, by
 * calling `claim` with each path until it doesn't fail because the name is taken. `claim` must
 * fail rather than use a folder already there. Resolves with the folder claimed.
 */
export async function claimFreeBatchFolder(
  trash: string,
  name: string,
  claim: (dir: string) => Promise<void>,
): Promise<string> {
  await mkdir(trash, { recursive: true });
  for (let attempt = 1; ; attempt += 1) {
    const dir = path.join(trash, attempt === 1 ? name : `${name}-${attempt}`);
    try {
      await claim(dir);
      return dir;
    } catch (error) {
      if (!isNameTaken(error)) {
        throw error;
      }
    }
  }
}

/** The folders of the batches in Prism's Trash at `trash`; none if it doesn't exist. */
export async function batchFoldersIn(trash: string): Promise<string[]> {
  try {
    const entries = await readdir(trash, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map(({ name }) => path.join(trash, name));
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
}

/**
 * Why Prism can't keep its Trash at `trash`, at the top of `top`, in a few words, or `null` if
 * it can: it must be able to write in the Trash, or make it.
 */
export async function whyNoPrismTrash({ top, trash }: { top: string; trash: string }) {
  try {
    await access(trash, constants.W_OK).catch(async (error: unknown) => {
      if (!isNotFound(error)) {
        throw error;
      }
      await access(top, constants.W_OK);
    });
    return null;
  } catch (error) {
    if (isReadOnly(error)) {
      return 'read-only';
    }
    if (isNotAllowed(error)) {
      return 'no permission to write at its top';
    }
    return errorMessage(error);
  }
}

/** The batches in Prism's Trash at `trash`, newest first; none if it doesn't exist. */
export async function listBatches(trash: string): Promise<PrismTrashBatchInfo[]> {
  const batches = await Promise.all(
    (await batchFoldersIn(trash)).map(async (dir) => {
      const manifest = await readManifest(dir).catch(() => null);
      const batch: PrismTrashBatchInfo = {
        entries: manifest?.items.length ?? 0,
        id: path.basename(dir),
        trashedAt: manifest?.trashedAt ?? null,
      };
      if (manifest?.view) {
        batch.view = manifest.view;
      }
      return batch;
    }),
  );
  // Names sort by when their runs began.
  return batches.toSorted((first, second) => second.id.localeCompare(first.id));
}

/** What the batch at `dir` holds at every depth, but its manifest and the system's clutter. */
export async function batchContents(dir: string): Promise<TrashCounts> {
  const counts: TrashCounts = { files: 0, folders: 0, photos: 0, size: 0, videos: 0 };
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  await Promise.all(
    entries
      .filter(
        ({ name, parentPath }) => !isIgnored(name) && !(parentPath === dir && name === MANIFEST),
      )
      .map(async (entry) => {
        if (entry.isDirectory()) {
          counts.folders += 1;
          return;
        }
        const kind = mediaKind(entry.name);
        if (kind === 'image') {
          counts.photos += 1;
        } else if (kind === 'video') {
          counts.videos += 1;
        } else {
          counts.files += 1;
        }
        // Read first: `+=` across an await would add to the total as it was before.
        const { size } = await lstat(path.join(entry.parentPath, entry.name));
        counts.size += size;
      }),
  );
  return counts;
}
