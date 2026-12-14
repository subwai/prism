import { open } from 'node:fs/promises';

/**
 * Waits until the disk holds everything written to `file`. Writes first change only the system's
 * memory and reach the disk later, so a power cut before then would lose them.
 */
export async function flushFile(file: string): Promise<void> {
  // Windows flushes only a file open for writing.
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
