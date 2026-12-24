/**
 * How far apart two modified times may be and still be the same file's: a catalog keeps them as
 * floating-point milliseconds, which a file system may round. The host allows the same.
 */
const MODIFIED_MS_TOLERANCE = 2;

/** Whether a file with `file`'s size and time, here or on another host, is the one the catalog lists. */
export function isSameFile(
  file: { size: number; mtimeMs: number },
  listed: { size: number | null; modifiedMs: number | null },
): boolean {
  return (
    listed.modifiedMs !== null &&
    file.size === listed.size &&
    Math.abs(file.mtimeMs - listed.modifiedMs) <= MODIFIED_MS_TOLERANCE
  );
}
