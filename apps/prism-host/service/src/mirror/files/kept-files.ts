import { isThere } from '#mirror/files/file-state';
import { moveEntry } from '#mirror/files/move-entry';
import type { Mirror } from '#mirror/mirror';
import { keptFolder } from '#mirror/mirror-folder';
import { findKeptDays } from '#repositories/kept-files-setting';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFound } from '@prism/shared/fs-errors';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The files a mirror replaced or deleted, kept on its own disk for a while, since syncing copies
// mistakes too. Each is in a folder of its own, named for its day and time, at the library path it
// had: `kept/2026-12-23/141530-x7Gq2a/Trips/beach.jpg`.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Moves the file or folder at `libraryPath`, if there is one, out of the library. */
export async function removeFromLibrary(mirror: Mirror, libraryPath: string): Promise<void> {
  const file = fileOfEntry(mirror.folder, libraryPath);
  if (!(await isThere(file))) {
    return;
  }
  await moveEntry(file, fileOfEntry(await makeFolderToKeepIn(mirror), libraryPath));
}

/** One run of bytes a patch is about to replace. */
export interface ReplacedBytes {
  offset: number;
  bytes: Buffer;
}

/**
 * Keeps the bytes a patch is about to replace in the file at `libraryPath`, rather than the whole
 * file: a line of JSON saying where each run was, then the runs one after another.
 */
export async function keepReplacedBytes(
  mirror: Mirror,
  options: { libraryPath: string; replaced: readonly ReplacedBytes[]; sizeBytes: number },
): Promise<void> {
  const { libraryPath, replaced, sizeBytes } = options;
  const ranges = replaced.map(({ bytes, offset }) => ({ length: bytes.length, offset }));
  const header = `${JSON.stringify({ path: libraryPath, ranges, sizeBytes })}\n`;
  const file = `${fileOfEntry(await makeFolderToKeepIn(mirror), libraryPath)}.replaced-bytes`;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    Buffer.concat([Buffer.from(header), ...replaced.map(({ bytes }) => bytes)]),
    {
      flush: true,
    },
  );
}

async function makeFolderToKeepIn(mirror: Mirror): Promise<string> {
  const now = new Date(mirror.nowMs()).toISOString();
  const dayFolder = path.join(keptFolder(mirror.folder), now.slice(0, 10));
  await mkdir(dayFolder, { recursive: true });
  const time = now.slice(11, 19).replaceAll(':', '');
  return mkdtemp(path.join(dayFolder, `${time}-`));
}

/** Deletes the days whose files have all been kept for as long as an owner chose. */
export async function deleteExpiredKeptFiles(
  { db, folder: libraryFolder, nowMs }: Pick<Mirror, 'db' | 'folder' | 'nowMs'>,
  signal: AbortSignal,
): Promise<void> {
  const folder = keptFolder(libraryFolder);
  let days: string[];
  try {
    days = await readdir(folder);
  } catch (error) {
    if (isNotFound(error)) {
      return;
    }
    throw error;
  }
  // A day is over a day after it starts, and its last file is kept from then.
  const expiredBefore = nowMs() - (findKeptDays(db) + 1) * DAY_MS;
  for (const day of days) {
    signal.throwIfAborted();
    if (Date.parse(day) <= expiredBefore) {
      // oxlint-disable-next-line no-await-in-loop -- one folder at a time is easy on the disk
      await rm(path.join(folder, day), { force: true, recursive: true });
    }
  }
}
