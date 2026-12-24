import { isThere } from '#disk/is-there';
import { LIBRARY_COPY_NOTE } from '@prism/media';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// A mirror's folder, and that of a primary another host replaced, look like any folder of photos
// to a Mac that opens them over the network or on the host itself. Edits made there never reach the
// library. So Prism Host leaves a note in such a folder, and Prism warns whoever opens it. It is
// only a warning: nothing stops the edits.

/** What the note says to someone who finds the file. Prism itself only looks whether it is there. */
const NOTE_TEXT = `Prism Host keeps this folder as a copy of a photo library.
Changes made here don't reach the library, and Prism Host may undo them.

If Prism Host no longer uses this folder, delete this file.
`;

/** Leaves the note in the library folder at `root`. */
export async function putLibraryCopyNote(root: string): Promise<void> {
  await writeFile(path.join(root, LIBRARY_COPY_NOTE), NOTE_TEXT);
}

/** Takes the note out of the library folder at `root`, if there is one. */
export async function removeLibraryCopyNote(root: string): Promise<void> {
  await rm(path.join(root, LIBRARY_COPY_NOTE), { force: true });
}

/** Whether the note is in the folder at `root`. Rejects when the disk can't say. */
export function hasLibraryCopyNote(root: string): Promise<boolean> {
  return isThere(path.join(root, LIBRARY_COPY_NOTE));
}
