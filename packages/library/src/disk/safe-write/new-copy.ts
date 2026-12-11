import type { FileState } from '#disk/safe-write/file-state';
import { copyFileMetadata, readFileId } from '@prism/fs-native';
import { randomUUID } from 'node:crypto';
import { open, stat, utimes } from 'node:fs/promises';
import path from 'node:path';

// The new copy of a file that a swap puts in its place: where it is written, and what it takes
// over from the file before it goes in.

/** One second, by which the new copy's modified time is put after the original's if need be. */
const ONE_SECOND_MS = 1000;

/**
 * A free, hidden name beside `file` for its new copy. It starts with a dot and has no extension,
 * so the library never lists it as a photo or video.
 */
export function newFilePathBeside(file: string): string {
  return path.join(path.dirname(file), `.prism-new-${randomUUID()}`);
}

/** Waits until the disk holds everything written to `file`. */
async function flushToDisk(file: string) {
  // Windows flushes only a file open for writing.
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Puts the new copy's modified time after the original's if it isn't, as for a photo whose time
 * was ahead of the clock, so whatever looks for changed files by their times sees the change.
 */
async function moveModifiedTimeAfter(newFile: string, before: FileState) {
  const written = await stat(newFile);
  if (written.mtimeMs <= before.mtimeMs) {
    await utimes(newFile, written.atime, new Date(before.mtimeMs + ONE_SECOND_MS));
  }
}

/**
 * Gives the new copy at `newFile`, written whole, the creation time and extended attributes of
 * `file`, which `before` describes, and a modified time after its, and flushes it to disk.
 * Resolves with the copy's file ID, which it keeps once swapped in.
 */
export async function finishNewCopy({
  file,
  newFile,
  before,
}: {
  file: string;
  newFile: string;
  before: FileState;
}): Promise<string> {
  await copyFileMetadata(file, newFile);
  await moveModifiedTimeAfter(newFile, before);
  await flushToDisk(newFile);
  return readFileId(newFile);
}
