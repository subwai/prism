import type { HostDatabase } from '#database/open';
import { missingFiles } from '#database/schema';
import { isAtOrInside, movedPath } from '#repositories/library-paths';
import type { FileState } from '@prism/sync';
import { and, asc, count, desc, eq, gt, lt } from 'drizzle-orm';

/** A file this mirror should hold but hasn't copied yet, as it is on the primary. */
export interface MissingFile extends FileState {
  path: string;
  /** The log entry that made the file missing. */
  loggedSequence: number;
}

/** A file's place in the order missing files are copied in. */
export type MissingFilePlace = Pick<MissingFile, 'loggedSequence' | 'path'>;

const COLUMNS = {
  contentHash: missingFiles.contentHash,
  loggedSequence: missingFiles.loggedSequence,
  modifiedTimeMs: missingFiles.modifiedMs,
  path: missingFiles.path,
  sizeBytes: missingFiles.sizeBytes,
};

export function saveMissingFile(db: HostDatabase, file: MissingFile): void {
  const row = {
    contentHash: file.contentHash,
    loggedSequence: file.loggedSequence,
    modifiedMs: file.modifiedTimeMs,
    path: file.path,
    sizeBytes: file.sizeBytes,
  };
  db.insert(missingFiles)
    .values(row)
    .onConflictDoUpdate({ set: row, target: missingFiles.path })
    .run();
}

/**
 * The missing file to copy after the one at `previous`, or the first for `null`: the newest logged
 * come first, and those one entry made missing go folder by folder.
 */
export function findNextMissingFile(
  db: HostDatabase,
  previous: MissingFilePlace | null,
): MissingFile | null {
  return (previous && findNextOfSameEntry(db, previous)) ?? findFirstOfOlderEntries(db, previous);
}

function findNextOfSameEntry(db: HostDatabase, previous: MissingFilePlace): MissingFile | null {
  const { loggedSequence, path } = previous;
  const row = db
    .select(COLUMNS)
    .from(missingFiles)
    .where(and(eq(missingFiles.loggedSequence, loggedSequence), gt(missingFiles.path, path)))
    .orderBy(asc(missingFiles.path))
    .limit(1)
    .get();
  return row ?? null;
}

function findFirstOfOlderEntries(
  db: HostDatabase,
  previous: MissingFilePlace | null,
): MissingFile | null {
  const newestLeft = db
    .select({ loggedSequence: missingFiles.loggedSequence })
    .from(missingFiles)
    .where(previous ? lt(missingFiles.loggedSequence, previous.loggedSequence) : undefined)
    .orderBy(desc(missingFiles.loggedSequence))
    .limit(1)
    .get();
  return newestLeft ? findNextOfSameEntry(db, { ...newestLeft, path: '' }) : null;
}

/** The missing file at exactly `path`, or `null` if none is. */
export function findMissingFile(db: HostDatabase, path: string): MissingFile | null {
  return db.select(COLUMNS).from(missingFiles).where(eq(missingFiles.path, path)).get() ?? null;
}

/** The paths of the first `limit` missing files, in the order they are copied in. */
export function listFirstMissingPaths(db: HostDatabase, limit: number): string[] {
  return db
    .select({ path: missingFiles.path })
    .from(missingFiles)
    .orderBy(desc(missingFiles.loggedSequence), desc(missingFiles.path))
    .limit(limit)
    .all()
    .map(({ path }) => path);
}

/** How many files are still to be copied. It reads the whole index, about 20 ms for 2 million. */
export function countMissingFiles(db: HostDatabase): number {
  return db.select({ count: count() }).from(missingFiles).get()?.count ?? 0;
}

/** Whether `path` is a missing file, or a folder holding one. */
export function hasMissingFiles(db: HostDatabase, path: string): boolean {
  const row = db
    .select({ path: missingFiles.path })
    .from(missingFiles)
    .where(isAtOrInside(missingFiles.path, path))
    .limit(1)
    .get();
  return row !== undefined;
}

/** Moves the missing file at `from`, and every one inside it, to its new path `to`. */
export function moveMissingFiles(db: HostDatabase, move: { from: string; to: string }): void {
  db.update(missingFiles)
    .set({ path: movedPath(missingFiles.path, move) })
    .where(isAtOrInside(missingFiles.path, move.from))
    .run();
}

/** Empties the list, before a comparison with the primary makes it anew. */
export function deleteAllMissingFiles(db: HostDatabase): void {
  db.delete(missingFiles).run();
}

/** Drops the missing file at `path`, and every one inside it if it was a folder. */
export function deleteMissingFiles(db: HostDatabase, path: string): void {
  db.delete(missingFiles).where(isAtOrInside(missingFiles.path, path)).run();
}
