import { copyFileMetadata, moveWithoutReplacing } from '@prism/fs-native';
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';

// A file that must be written anew, rather than changed in place, is written as a new file
// beside the old one and swapped in only once it is whole on disk. The swap never writes over a
// file: the old file is moved aside to a free name, the new one is moved to the old one's name,
// and only then is the old one deleted. A power cut partway leaves both files on disk, under the
// names below, and never a half-written photo.
//
// The new file takes the old one's creation time and extended attributes first, which is where
// Finder's tags live, so the swap changes nothing the user sees of the file but its contents.
//
// The names start with a dot and have no extension, so the library lists neither as a photo.

/** How a swap ended. */
export type SwapResult =
  | {
      /** The new file has the old one's name, and the old one is gone. */
      kind: 'swapped';
    }
  | {
      /**
       * The new file has the old one's name, but the old one couldn't be deleted and is still
       * beside it, under a hidden name.
       */
      kind: 'swapped-old-left';
      /** Where the old file is. */
      oldFile: string;
      /** Why it couldn't be deleted. */
      error: unknown;
    };

/** One second, by which the new file's modified time is put after the old one's if need be. */
const ONE_SECOND_MS = 1000;

/** A new, free path beside `file`, for the new file or the old one while they are swapped. */
export function swapPathBeside(file: string, role: 'new' | 'old'): string {
  return path.join(path.dirname(file), `.prism-${role}-${randomUUID()}`);
}

/** Rejects if `file` is no longer as `before` describes it: someone else wrote it since. */
async function requireUnchangedSince(file: string, before: Stats) {
  const now = await stat(file);
  if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
    throw new Error('It changed while it was being rewritten. Try again.');
  }
}

/**
 * Puts the new file's modified time after the old one's if it isn't, as for a photo whose time
 * was ahead of the clock, so whatever looks for changed files by their times sees the change.
 */
async function moveModifiedTimeAfter(newFile: string, before: Stats) {
  const written = await stat(newFile);
  if (written.mtimeMs <= before.mtimeMs) {
    await utimes(newFile, written.atime, new Date(before.mtimeMs + ONE_SECOND_MS));
  }
}

/** Moves `old` back to `file` after a swap that failed, or says where the file is. */
async function moveBack(old: string, file: string, failure: unknown): Promise<never> {
  try {
    await moveWithoutReplacing(old, file);
  } catch (error) {
    throw new Error(`It couldn’t be put back, and is at ${old}.`, { cause: error });
  }
  throw failure;
}

/** Deletes the old file once the new one has its name, or says it is still there. */
async function deleteOldFile(oldFile: string): Promise<SwapResult> {
  try {
    await unlink(oldFile);
    return { kind: 'swapped' };
  } catch (error) {
    return { error, kind: 'swapped-old-left', oldFile };
  }
}

/**
 * Swaps `newFile`, written whole and flushed to disk, in for `file`, which `before` describes as
 * it was read to make the new file. The new file takes `file`'s creation time and extended
 * attributes first. Rejects, changing nothing, if `file` was written since. The old file is moved
 * aside rather than copied, and deleted once the new one has its name; if that delete fails, the
 * swap still happened, and the result says where the old file is.
 */
export async function swapInNewFile(
  file: string,
  newFile: string,
  before: Stats,
): Promise<SwapResult> {
  await copyFileMetadata(file, newFile);
  await moveModifiedTimeAfter(newFile, before);
  await requireUnchangedSince(file, before);
  const old = swapPathBeside(file, 'old');
  await moveWithoutReplacing(file, old);
  try {
    await moveWithoutReplacing(newFile, file);
  } catch (error) {
    await moveBack(old, file, error);
  }
  return deleteOldFile(old);
}
