/** One version of a file, told apart from the versions before and after it by its size and time. */
export interface FileVersion {
  modifiedTimeMs: number;
  sizeBytes: number;
}

/**
 * How far apart two modified times may be and still be the same one: times are kept and sent as
 * floating-point milliseconds, and lose a little of their precision on the way to and from a disk.
 *
 * It is far below the 2 s that notes allow in `merge/file-match.ts`, which has to match a file on
 * two systems that keep times at different precisions. Prism can change a file twice within 2 s
 * without changing its size, so where both sides hold the exact time, only rounding is allowed.
 */
const ROUNDING_TOLERANCE_MS = 2;

/** Whether two modified times are the same one, give or take rounding. */
export function isSameModifiedTime(firstMs: number, secondMs: number): boolean {
  return Math.abs(firstMs - secondMs) <= ROUNDING_TOLERANCE_MS;
}

/** Whether two looks at a file, here or on another host, found the same version of it. */
export function isSameFileVersion(first: FileVersion, second: FileVersion): boolean {
  return (
    first.sizeBytes === second.sizeBytes &&
    isSameModifiedTime(first.modifiedTimeMs, second.modifiedTimeMs)
  );
}
