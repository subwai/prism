import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { lstat } from 'node:fs/promises';

/**
 * Whether a file or folder is at `file`. Rejects when the disk can't say, as an offline share
 * can't, rather than answering no: a missing answer is not a missing file.
 */
export async function isThere(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}
