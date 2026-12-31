import { flushFile } from '#disk/safe-write/flush-file';
import { newFilePathBeside } from '#disk/safe-write/new-copy';
import { moveWithoutReplacing } from '@prism/fs-native';
import { rm, writeFile } from 'node:fs/promises';

/**
 * Adds a file holding `bytes` at `file`, where nothing may be yet: it is written and flushed under a
 * hidden name beside it, then given its own, so nobody ever sees half of it. Rejects with `EEXIST`,
 * leaving what is there alone, if the name is taken.
 */
export async function addNewFile(file: string, bytes: Uint8Array): Promise<void> {
  const newFile = newFilePathBeside(file);
  try {
    await writeFile(newFile, bytes, { flag: 'wx' });
    await flushFile(newFile);
    await moveWithoutReplacing(newFile, file);
  } catch (error) {
    await rm(newFile, { force: true }).catch(() => null);
    throw error;
  }
}
