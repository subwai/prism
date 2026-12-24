import { hasEverBeenPrimary } from '#auth/primary-records';
import { isSameVersion, lookAt, setModifiedTime } from '#mirror/files/file-state';
import type { Mirror } from '#mirror/mirror';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { debug, errorMessage } from '@prism/shared';
import type { FileState } from '@prism/sync';

// Some disks round the time a file was changed: exFAT to a hundredth of a second, a Mac's older
// format to a second, FAT to two. So a copy of the library that someone carried over on such a disk
// has nearly the right times, and a mirror started from it would take every file for another version.

const log = debug('host:mirror');

/** The most that a disk rounds a time by. */
const MAX_ROUNDING_MS = 2000;

/** A time that every disk which rounds to a hundredth of a second or more would change. */
const UNROUNDED_TIME_MS = Date.parse('2020-01-01T00:00:01.235Z');

/**
 * Whether the files in the mirror's folder may be ones someone copied there: the mirror has yet to
 * compare itself for the first time, so it wrote none of them. A host that was the primary before
 * wrote its own, with exact times.
 */
export function mayHaveRoundedTimes({ db }: Mirror, hostKey: string): boolean {
  const { caughtUpAtMs, lastApplied } = findMirrorProgress(db);
  return caughtUpAtMs === null && lastApplied === null && !hasEverBeenPrimary(db, hostKey);
}

/**
 * Gives `file` the exact time it has on the primary, if it is that size and its own time is no
 * further off than rounding makes it. A file that can't be changed is left to be copied again.
 */
export async function undoRounding(
  file: string,
  onPrimary: Pick<FileState, 'modifiedTimeMs' | 'sizeBytes'>,
): Promise<void> {
  const found = await lookAt(file);
  if (!found?.isFile() || found.size !== onPrimary.sizeBytes) {
    return;
  }
  const isExact = isSameVersion(
    { modifiedTimeMs: found.mtimeMs, sizeBytes: found.size },
    onPrimary,
  );
  if (isExact || Math.abs(found.mtimeMs - onPrimary.modifiedTimeMs) > MAX_ROUNDING_MS) {
    return;
  }
  try {
    await setModifiedTime(file, onPrimary.modifiedTimeMs);
  } catch (error) {
    log('couldn’t set the time of %s: %s', file, errorMessage(error));
  }
}

/**
 * Whether the disk `file` is on rounds times, which it tries on `file` itself. A mirror tells which
 * files changed by their times, so on such a disk it would copy them all again and again.
 */
export async function isOnRoundingDisk(file: string): Promise<boolean> {
  await setModifiedTime(file, UNROUNDED_TIME_MS);
  const found = await lookAt(file);
  const sizeBytes = found?.size ?? 0;
  return !isSameVersion(
    { modifiedTimeMs: found?.mtimeMs ?? 0, sizeBytes },
    { modifiedTimeMs: UNROUNDED_TIME_MS, sizeBytes },
  );
}
