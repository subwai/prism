import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { type FileState, isSameFileVersion } from '@prism/sync';
import type { Stats } from 'node:fs';
import { lstat, utimes } from 'node:fs/promises';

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

/** Whether `file` is there in `state`, by its size and modified time. */
export async function isInState(file: string, state: FileState): Promise<boolean> {
  const found = await lookAt(file);
  return (
    found !== null &&
    found.isFile() &&
    isSameFileVersion({ modifiedTimeMs: found.mtimeMs, sizeBytes: found.size }, state)
  );
}

export async function setModifiedTime(file: string, modifiedTimeMs: number): Promise<void> {
  const time = new Date(modifiedTimeMs);
  await utimes(file, time, time);
}
