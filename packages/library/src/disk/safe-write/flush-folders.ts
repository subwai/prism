import { isNotFound } from '#disk/fs-errors';
import { flushFolder } from '@prism/fs-native';
import path from 'node:path';

// A move or a delete first changes only the system's memory, and the disk catches up seconds
// later, so a power cut in between can undo it. The journal waits for the disk at every record,
// so without a flush it could say a move is done while the disk still had the files where they
// were: recovery would then act on a move that never happened, such as deleting the original of a
// swap whose new copy never got its name. So each move is flushed before the journal records it
// done or forgets it.

/**
 * Waits until the disk holds the names in the folders that hold `files`, each folder once. A
 * folder that is gone, such as an aside folder another writer removed as empty, has nothing to
 * flush.
 */
export async function flushFoldersOf(...files: string[]): Promise<void> {
  for (const folder of new Set(files.map((file) => path.dirname(file)))) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one or two folders, one after another
      await flushFolder(folder);
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
}
