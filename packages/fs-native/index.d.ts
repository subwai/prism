/**
 * Moves the file, link, or folder at `source` to `target` on the same volume, failing with an
 * `EEXIST` error instead of replacing an entry that is already at `target`. A rename that only
 * changes the capitalization of the same entry on a case-insensitive disk stays allowed.
 */
export function moveWithoutReplacing(source: string, target: string): Promise<void>;
