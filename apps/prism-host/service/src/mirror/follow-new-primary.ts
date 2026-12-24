import type { LoadedHostIdentity } from '#auth/identity';
import { readNewestPrimaryRecord } from '#auth/primary-records';
import { type HostDatabase, runHostTransaction } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { isOnNetworkShare, markMirrorFolder } from '#mirror/mirror-folder';
import {
  type MirrorRefusal,
  pairWithPrimary,
  type PairWithPrimaryOptions,
  refuse,
} from '#mirror/pair-with-primary';
import { updateHostRole } from '#repositories/host-identity';
import { deleteMirrorProgress } from '#repositories/mirror-progress';
import { type MirrorSource, saveMirrorSource } from '#repositories/mirror-source';
import { deleteOperationLogHead } from '#repositories/operation-log-head';
import { deleteAllOperations } from '#repositories/operations';
import { errorMessage } from '@prism/shared';
import { fingerprintsEqual } from '@prism/sync';

export type FollowNewPrimaryResult = { kind: 'ok'; primaryOrigin: string } | MirrorRefusal;

/**
 * Has this host follow the host an owner moved the primary to, keeping the copy it already has. It
 * is either another mirror of the library, or the old primary itself, which becomes a mirror.
 *
 * A mirror carries on where it was in the log, as the new primary's log continues the old one's.
 * Either way, the next check changes no file until owners' signed records name the new primary.
 */
export async function followNewPrimary(
  options: PairWithPrimaryOptions & { db: HostDatabase; library: HostLibraryRuntime | null },
): Promise<FollowNewPrimaryResult> {
  const { db, host, library } = options;
  if (host.role !== 'mirror' && !wasPrimary(db, host)) {
    return refuse(409, 'This host is neither a mirror nor the library’s old primary.');
  }
  const primary = await pairWithPrimary(options);
  if (primary.kind === 'error') {
    return primary;
  }
  const { libraryId, source } = primary;
  if (libraryId !== host.libraryId) {
    return refuse(409, 'That host is the primary of another library.');
  }
  if (host.role === 'mirror') {
    saveMirrorSource(db, source);
  } else {
    const problem = await takeOwnLibrary(library, host.hostId);
    if (problem !== null) {
      return refuse(409, problem);
    }
    becomeMirrorOf(db, source);
  }
  return { kind: 'ok', primaryOrigin: source.origin };
}

/** Whether this host stopped being the primary because an owner moved that to another host. */
function wasPrimary(db: HostDatabase, host: LoadedHostIdentity): boolean {
  const record = readNewestPrimaryRecord(db);
  return (
    host.role === 'read-only' &&
    record !== null &&
    !fingerprintsEqual(record.primaryHostKey, host.spkiFingerprint)
  );
}

/** Marks the library this host was the primary of as a mirror's copy, or says why it can't. */
async function takeOwnLibrary(
  library: HostLibraryRuntime | null,
  mirrorHostId: string,
): Promise<string | null> {
  // An unplugged disk can leave an empty folder, which would be marked in the library's place.
  if (!library || !(await library.checkOnline())) {
    return 'This host’s library folder isn’t there. Is its disk connected?';
  }
  const { libraryId, libraryRootPath } = library;
  try {
    if (await isOnNetworkShare(libraryRootPath)) {
      return 'A mirror needs a folder on this host’s own disks, not on a network share.';
    }
    await markMirrorFolder(libraryRootPath, { libraryId, mirrorHostId });
    return null;
  } catch (error) {
    return `Couldn’t write into the library folder: ${errorMessage(error)}`;
  }
}

/**
 * Makes the old primary a mirror. It starts by comparing its files with the new primary's, as a
 * new mirror does, since its folder may have changed after it stopped logging. Its own log
 * goes, as only a primary gives one out: a mirror that still lacked some of it compares instead.
 */
function becomeMirrorOf(db: HostDatabase, source: MirrorSource): void {
  runHostTransaction(db, () => {
    deleteAllOperations(db);
    deleteOperationLogHead(db);
    deleteMirrorProgress(db);
    saveMirrorSource(db, source);
    updateHostRole(db, 'mirror');
  });
}
