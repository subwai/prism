import { isNotFound, isSystemError } from '#disk/fs-errors';
import { readLibraryIdFile } from '#disk/library-identity';
import { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { createHash } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';

// The desktop app opens each window's library in a worker of its own, and two windows can open
// the same folder. A journal has one writer at a time, so each library has a few numbered journal
// files, and a worker takes the first one no other worker has open. A file left by a worker that
// crashed is taken by the next worker to find it free, which then finishes or undoes what it
// records.
//
// The files are named after the library's ID where its folder has an ID file, and after the
// folder's path otherwise. A path isn't enough to find a crashed worker's journal again: macOS
// mounts a share under a new name, such as `/Volumes/Photos-1`, when an old mount lingers, and a
// library can be reached through more than one path. A library with no ID file has nothing better,
// so there the records wait until the folder is opened at the same path again, as they also do if
// the folder is given an ID file between the crash and the next start.

/** How many workers may write into the same library at once: one per window open on it. */
const JOURNALS_PER_LIBRARY = 8;

/**
 * The library ID the folder at `root` says it has, or `null` if it has no ID file, or one this
 * build can't read, such as a newer Prism's: that is no reason to refuse a rating. Rejects when the
 * disk can't say, rather than taking the library for one with no ID.
 */
async function libraryIdOf(root: string): Promise<string | null> {
  try {
    return (await readLibraryIdFile(root))?.libraryId ?? null;
  } catch (error) {
    if (isSystemError(error)) {
      throw error;
    }
    return null;
  }
}

/** Short hash prefix for a journal name key (`path:...` or `library:...`). */
function journalPrefix(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** The start of the names of the journals of the library at `root`: a hash of its ID, or its path. */
async function journalNameFor(root: string): Promise<string> {
  const libraryId = await libraryIdOf(root);
  return journalPrefix(libraryId === null ? `path:${root}` : `library:${libraryId}`);
}

/** The existing `.db` files in `folder`, or an empty set if `folder` doesn't exist yet. */
async function existingJournalFiles(folder: string): Promise<Set<string>> {
  try {
    const names = await readdir(folder);
    return new Set(names.filter((name) => name.endsWith('.db')));
  } catch (error) {
    if (isNotFound(error)) {
      return new Set();
    }
    throw error;
  }
}

/** Opens the first existing, unlocked journal matching `prefix` in `existing`, or `null`. */
function openFirstExisting(
  folder: string,
  prefix: string,
  existing: ReadonlySet<string>,
): ApplyJournal | null {
  for (let number = 1; number <= JOURNALS_PER_LIBRARY; number += 1) {
    const fileName = `${prefix}-${number}.db`;
    if (!existing.has(fileName)) {
      continue;
    }
    const opening = ApplyJournal.open(path.join(folder, fileName));
    if (opening.kind === 'opened') {
      return opening.journal;
    }
  }
  return null;
}

/**
 * Opens an existing free journal for the library at `root` if one already exists in `folder`,
 * without creating any new file. When `folder` has no journal files at all, or a journal named
 * after `root` already exists locally, this never touches the library's folder (so plain SMB
 * launches don't hit the share or create empty journal databases).
 */
export async function openExistingJournalForLibrary({
  folder,
  root,
}: {
  folder: string;
  root: string;
}): Promise<ApplyJournal | null> {
  const existing = await existingJournalFiles(folder);
  if (existing.size === 0) {
    return null;
  }
  const byPath = openFirstExisting(folder, journalPrefix(`path:${root}`), existing);
  if (byPath !== null) {
    return byPath;
  }
  const libraryId = await libraryIdOf(root).catch(() => null);
  if (libraryId === null) {
    return null;
  }
  return openFirstExisting(folder, journalPrefix(`library:${libraryId}`), existing);
}

/**
 * Opens the first free journal for the library at `root`, among the files kept for it in
 * `folder`, which is created if need be. Reads the library's folder, so it is for the first write
 * rather than for opening the library, which never waits for a share. Rejects if every one is in use.
 */
export async function openJournalForLibrary({
  folder,
  root,
}: {
  folder: string;
  root: string;
}): Promise<ApplyJournal> {
  await mkdir(folder, { recursive: true });
  const name = await journalNameFor(root);
  for (let number = 1; number <= JOURNALS_PER_LIBRARY; number += 1) {
    const opening = ApplyJournal.open(path.join(folder, `${name}-${number}.db`));
    if (opening.kind === 'opened') {
      return opening.journal;
    }
  }
  throw new Error(
    `This folder is open in more than ${JOURNALS_PER_LIBRARY} windows. Close one to change its photos.`,
  );
}
