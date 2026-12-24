import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import type { FileState } from '@prism/sync';
import type { Stats } from 'node:fs';
import { lstat, utimes } from 'node:fs/promises';

/**
 * How far a file's modified time may be from the one the mirror gave it, for the precision times
 * lose on their way to the disk. It is far below the 2 s that notes allow, since Prism can change
 * a file twice within that without changing its size.
 */
const TOLERANCE_MS = 2;

type FileVersion = Pick<FileState, 'modifiedTimeMs' | 'sizeBytes'>;

/** What is at `file`, or `null` if nothing is. */
export async function lookAt(file: string): Promise<Stats | null> {
  try {
    return await lstat(file);
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
}

/** Whether a file or folder is at `file`. */
export async function isThere(file: string): Promise<boolean> {
  return (await lookAt(file)) !== null;
}

/** Whether `file` is there in `state`, by its size and modified time. */
export async function isInState(file: string, state: FileState): Promise<boolean> {
  const found = await lookAt(file);
  return (
    found !== null &&
    found.isFile() &&
    isSameVersion({ modifiedTimeMs: found.mtimeMs, sizeBytes: found.size }, state)
  );
}

/** Whether two states are of one version of a file, by its size and modified time. */
export function isSameVersion(first: FileVersion, second: FileVersion): boolean {
  return (
    first.sizeBytes === second.sizeBytes &&
    Math.abs(first.modifiedTimeMs - second.modifiedTimeMs) <= TOLERANCE_MS
  );
}

export async function setModifiedTime(file: string, modifiedTimeMs: number): Promise<void> {
  const time = new Date(modifiedTimeMs);
  await utimes(file, time, time);
}
