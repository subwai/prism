import { isNotFound, isNotSupported } from '#disk/fs-errors';
import { flushFolder } from '@prism/fs-native';
import path from 'node:path';

// A move or a delete first changes only the system's memory, and the disk catches up seconds
// later, so a power cut in between can undo it. The journal waits for the disk at every record,
// so without a flush it could say a move is done while the disk still had the files where they
// were: recovery would then act on a move that never happened, such as deleting the original of a
// swap whose new copy never got its name. So each move is flushed before the journal records it
// done or forgets it.
//
// On a network share, only the server can commit a rename, and it does so itself, so there is
// nothing for the client to flush. What each system's client does when asked:
//
// - macOS: Apple's SMB client answers `fsync` on a folder at once, sending nothing, and refuses
//   `F_FULLFSYNC` on anything but a file; `@prism/fs-native` falls back from the one to the other,
//   as SQLite does, so a flush there just succeeds. (From Apple's open SMBClient source.)
// - Windows: `FlushFileBuffers` on a folder over SMB becomes an SMB2 FLUSH. A Samba server allows
//   it on a folder opened to add files, which this one is, and without strict sync, its default,
//   answers it without syncing. What a Windows server answers is not verified.
// - Linux: not verified.
//
// So a flush the filesystem says it can't do at all is skipped, as there is nothing it could
// flush, and any other failure is thrown.

/**
 * Waits until the disk holds the names in the folders that hold `files`, each folder once. A
 * folder that is gone, such as an aside folder another writer removed as empty, has nothing to
 * flush, and one on a filesystem that can't flush folders is skipped; see above.
 */
export async function flushFoldersOf(...files: string[]): Promise<void> {
  for (const folder of new Set(files.map((file) => path.dirname(file)))) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one or two folders, one after another
      await flushFolder(folder);
    } catch (error) {
      if (!isNotFound(error) && !isNotSupported(error)) {
        throw error;
      }
    }
  }
}
