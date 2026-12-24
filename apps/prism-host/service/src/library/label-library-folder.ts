import type { LoadedHostIdentity } from '#auth/identity';
import { wasPrimary } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import { type PhotoLibrary, putLibraryCopyNote, removeLibraryCopyNote } from '@prism/library';
import { debug, errorMessage } from '@prism/shared';

const log = debug('host:library');

/**
 * Leaves a note in the library's folder if this host keeps only a copy there, as a mirror or as a
 * primary another host replaced, so a Mac that opens the folder directly gets it read-only. Takes the
 * note out again on the primary. Any other host only shares the library, and leaves its folder
 * alone.
 *
 * It waits for the first check that finds the folder, as its disk may be connected late.
 */
export function labelLibraryFolder(options: {
  db: HostDatabase;
  host: Pick<LoadedHostIdentity, 'role' | 'spkiFingerprint'>;
  library: Pick<PhotoLibrary, 'root' | 'share'>;
}): void {
  const { db, host, library } = options;
  const isPrimary = host.role === 'primary';
  if (!isPrimary && host.role !== 'mirror' && !wasPrimary(db, host)) {
    return;
  }
  const stop = library.share.onFolderChecked(() => {
    if (library.share.state !== 'online') {
      return;
    }
    stop();
    const change = isPrimary ? removeLibraryCopyNote : putLibraryCopyNote;
    change(library.root).catch((error: unknown) =>
      log('labelling the library folder failed: %s', errorMessage(error)),
    );
  });
}
