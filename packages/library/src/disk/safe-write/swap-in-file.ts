import {
  type ExpectedFile,
  type FileState,
  isAsExpected,
  readFileState,
} from '#disk/safe-write/file-state';
import { finishNewCopy, newFilePathBeside } from '#disk/safe-write/new-copy';
import { type BusyRetries, retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { readFileId } from '@prism/fs-native';
import { rename, rm } from 'node:fs/promises';

// A change that alters a file's length is written to a hidden temp file beside the original,
// flushed to disk with the original's creation time and extended attributes, and then atomically
// renamed over the original. The filesystem guarantees the original is either untouched or
// replaced whole, with no apply journal or aside folder needed.

/** A change that writes a file anew and atomically replaces the original with it. */
export interface NewFileSwap {
  /** The file, by its full path. */
  file: string;
  /** The file as the caller saw it; the swap is called off if it no longer is. */
  expected: ExpectedFile;
  /** Writes the whole new copy at `newFile`, and checks it holds what it should. */
  writeNewFile: (newFile: string) => Promise<void>;
}

/** How a swap ended. */
export type SwapOutcome =
  | {
      /** The new copy atomically replaced the file. */
      kind: 'swapped';
      /** The original's file ID. */
      oldFileId: string;
      /** The file as the swap left it, with the new copy's file ID. */
      after: FileState;
    }
  | {
      /** The file isn't as the caller saw it any more; the swap was called off. */
      kind: 'file-changed';
      reason: string;
    }
  | {
      /** Another writer held the file for longer than the retries waited; nothing changed. */
      kind: 'busy';
    };

/**
 * Writes a new copy of `request.file` beside it, flushes it, checks the original hasn't changed,
 * and atomically renames the new copy into place. Always cleans up the temp copy if anything
 * stops before the rename.
 */
export async function swapInNewFile({
  request,
  retries,
}: {
  request: NewFileSwap;
  retries: BusyRetries;
}): Promise<SwapOutcome> {
  const { file, expected } = request;
  const before = { ...expected, fileId: expected.fileId ?? (await readFileId(file)) };
  const newFile = newFilePathBeside(file);
  let replaced = false;
  try {
    await request.writeNewFile(newFile);
    await finishNewCopy({ before, file, newFile });
    if (!isAsExpected(await readFileState(file), before)) {
      return { kind: 'file-changed', reason: 'It changed on disk since it was read.' };
    }
    const moved = await retryWhileBusy(() => rename(newFile, file), retries);
    if (moved.kind === 'busy') {
      return { kind: 'busy' };
    }
    replaced = true;
    return { after: await readFileState(file), kind: 'swapped', oldFileId: before.fileId };
  } finally {
    if (!replaced) {
      await rm(newFile, { force: true }).catch(() => null);
    }
  }
}
