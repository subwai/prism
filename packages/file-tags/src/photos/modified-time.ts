import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

/** One second, by which a write moves the modified time forward if the system didn't. */
const ONE_SECOND_MS = 1000;

/**
 * Moves the photo's modified time past the one in `before` if the write didn't, as on a disk that
 * keeps it to the second, or for a photo whose time was ahead of the clock. Whatever looks for
 * changed files by their size and modified time would otherwise miss the new tags.
 */
export async function moveModifiedTimeForward(handle: FileHandle, before: Stats): Promise<void> {
  const after = await handle.stat();
  if (after.mtimeMs <= before.mtimeMs) {
    await handle.utimes(after.atime, new Date(before.mtimeMs + ONE_SECOND_MS));
  }
}
