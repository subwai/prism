import { moveWithoutReplacing } from '@prism/fs-native';
import { isIgnored } from '@prism/media';
import { isNameTaken } from '@prism/shared/fs-errors';
import { chooseFreeName, normalizeLibraryPath } from '@prism/sync';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

// A new file goes into its folder under its own name if that is free, or else the first free
// "name (2)", "name (3)"…, as the merge rules say. Names are compared as the disk compares them,
// ignoring case and Unicode form, so `IMG_1.JPG` counts as taken by `img_1.jpg`. The move itself
// fails rather than replace anything, so a name another writer takes at the last moment only
// sends it on to the next free one.

/** The name `name` is compared by: its Unicode form and case set aside. */
function matchKeyOf(name: string): string {
  const parsed = normalizeLibraryPath(name);
  return parsed.kind === 'valid' ? parsed.value.matchKey : name.toLowerCase();
}

/**
 * Moves `file` into `folder` under `desiredName` or the first free name like it, never over
 * another file. Names Prism keeps for itself, such as its Trash's, count as taken. Returns the
 * name it was given.
 */
export async function moveUnderFreeName(options: {
  file: string;
  folder: string;
  desiredName: string;
}): Promise<string> {
  const { desiredName, file, folder } = options;
  const taken = new Set((await readdir(folder)).map((name) => matchKeyOf(name)));
  for (;;) {
    const name = chooseFreeName({
      desiredName,
      isNameTaken: (candidate) => isIgnored(candidate) || taken.has(matchKeyOf(candidate)),
    });
    try {
      // oxlint-disable-next-line no-await-in-loop -- each try waits on the one before
      await moveWithoutReplacing(file, path.join(folder, name));
      return name;
    } catch (error) {
      if (!isNameTaken(error)) {
        throw error;
      }
      taken.add(matchKeyOf(name));
    }
  }
}
