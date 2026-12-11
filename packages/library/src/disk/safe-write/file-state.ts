import { isNotFound } from '#disk/fs-errors';
import { readFileId } from '@prism/fs-native';
import { stat } from 'node:fs/promises';

/** A file as it was when it was looked at. */
export interface FileState {
  /** Its ID on its disk, as an exact decimal string (see `@prism/fs-native`'s `readFileId`). */
  fileId: string;
  /** Its size in bytes. */
  size: number;
  /** Its modified time, in milliseconds since 1970. */
  mtimeMs: number;
}

/** A file as the caller saw it before asking for a write, which the write checks first. */
export interface ExpectedFile {
  size: number;
  mtimeMs: number;
  /** Its ID on its disk, checked when given. */
  fileId?: string;
}

/**
 * How far apart two modified times may be and still count as the same. A time in milliseconds,
 * kept as a float, holds only about a microsecond's precision.
 */
const SAME_TIME_MS = 0.001;

/** Whether the file now, `state`, is still the one `expected` describes. */
export function isAsExpected(state: FileState, expected: ExpectedFile): boolean {
  return (
    state.size === expected.size &&
    Math.abs(state.mtimeMs - expected.mtimeMs) < SAME_TIME_MS &&
    (expected.fileId === undefined || state.fileId === expected.fileId)
  );
}

/** The file at `file` as it is now. */
export async function readFileState(file: string): Promise<FileState> {
  const [fileId, stats] = await Promise.all([readFileId(file), stat(file)]);
  return { fileId, mtimeMs: stats.mtimeMs, size: stats.size };
}

/** The file at `file` as it is now, or `null` if nothing is there. */
export async function readFileStateIfThere(file: string): Promise<FileState | null> {
  try {
    return await readFileState(file);
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}
