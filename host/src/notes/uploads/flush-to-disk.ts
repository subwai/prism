import { open } from 'node:fs/promises';

// Writing a file, or renaming one, first changes only the system's memory; the disk catches up
// later. A power cut before then loses the change. These wait until the disk has it.

/** Waits until the disk holds everything written to `file`. */
export async function flushFile(file: string): Promise<void> {
  // Windows flushes only a file open for writing.
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Waits until the disk holds the names in `folder`, such as a file just moved into it. Node can't
 * open a folder on Windows to flush it, so there the move is left to NTFS, which keeps renames in
 * a log of its own and writes them out within seconds.
 */
export async function flushFolder(folder: string): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }
  const handle = await open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
