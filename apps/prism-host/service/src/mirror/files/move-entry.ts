import { flushFolder, moveWithoutReplacing } from '@prism/fs-native';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * Moves the file or folder `from` to `to`, making the folders above it, and waits until the disk
 * holds the move: the mirror records what it applied, so a power cut must not undo it after.
 * Fails if something is at `to`.
 */
export async function moveEntry(from: string, to: string): Promise<void> {
  const parent = path.dirname(to);
  await mkdir(parent, { recursive: true });
  await moveWithoutReplacing(from, to);
  await flushFolder(parent);
}
