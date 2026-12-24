import { isSameModifiedTime } from '@prism/sync';

/** Whether a file with `file`'s size and time, here or on another host, is the one the catalog lists. */
export function isSameFile(
  file: { size: number; mtimeMs: number },
  listed: { size: number | null; modifiedMs: number | null },
): boolean {
  return (
    listed.modifiedMs !== null &&
    file.size === listed.size &&
    isSameModifiedTime(file.mtimeMs, listed.modifiedMs)
  );
}
