import type { RecoveryOutcome } from '#disk/safe-write/recovery';
import type { PhotoLibrary } from '#library/library';

/**
 * Finishes or undoes the writes into the library's originals that a crash or power cut left
 * unfinished; see `SafeWriter.recoverUnfinishedWrites`. It waits for a folder that can be
 * reached: on an offline share every file would look gone. While the folder is offline it does
 * nothing and resolves with no outcomes, and the journal keeps its records for the next start.
 */
export async function recoverUnfinishedWrites(library: PhotoLibrary): Promise<RecoveryOutcome[]> {
  if ((await library.share.check()) !== 'online') {
    return [];
  }
  return library.writer.recoverUnfinishedWrites();
}
