import { isNotFound } from '@prism/shared/fs-errors';
import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';

// `lstat` reads what the disk records of a file: its size, its times and its number on the disk,
// for a link the link itself rather than what it points to.
// `dev` is the number of the disk a file is on, which tells whether two paths are on one disk.

/** Where an entry put in the Trash is now, by full paths. */
export interface LandedInTrash {
  landed: string;
  /** Where the photo's sidecar is, or `null` if none went with it. */
  sidecarLanded: string | null;
}

/** Rejects if nothing is at `file`. A link counts as itself, not as what it points at. */
export async function requireEntryAt(file: string): Promise<void> {
  await lstat(file);
}

/** The device, or volume, that `file` is on. A link counts as itself. */
export async function deviceOf(file: string): Promise<number> {
  return (await lstat(file)).dev;
}

/** Whether nothing is at `file`. */
export async function isPathFree(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return false;
  } catch (error) {
    if (isNotFound(error)) {
      return true;
    }
    throw error;
  }
}

/** Makes the folders that `file` goes in, if they are not there yet. */
export async function makeParentFolders(file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
}
