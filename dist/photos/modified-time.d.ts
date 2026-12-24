import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
/**
 * Moves the photo's modified time past the one in `before` if the write didn't, as on a disk that
 * keeps it to the second, or for a photo whose time was ahead of the clock. Whatever looks for
 * changed files by their size and modified time would otherwise miss the new tags.
 */
export declare function moveModifiedTimeForward(handle: FileHandle, before: Stats): Promise<void>;
