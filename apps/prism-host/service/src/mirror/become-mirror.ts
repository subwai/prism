import { type HostDatabase, runHostTransaction } from '#database/open';
import { validateLibraryRootPath } from '#disk/path-safety';
import { claimMirrorFolder, isOnNetworkShare, type MirrorIdentity } from '#mirror/mirror-folder';
import {
  type MirrorRefusal,
  pairWithPrimary,
  type PairWithPrimaryOptions,
  refuse,
} from '#mirror/primary/pair-with-primary';
import { updateHostLibraryRoot, updateHostRole } from '#repositories/host-identity';
import { saveMirrorSource } from '#repositories/mirror-source';
import { readVolumeIdentity } from '@prism/library';
import { errorMessage } from '@prism/shared';
import path from 'node:path';

export interface BecomeMirrorOptions extends PairWithPrimaryOptions {
  /** Folders the library must be inside, or `undefined` for any. */
  allowedRoots?: readonly string[];
  db: HostDatabase;
  /** What to call the folder for this host's copy of the library. */
  folderName: string;
  /** The folder on this host to make the copy's folder in. */
  location: string;
}

export type BecomeMirrorResult =
  | { kind: 'ok'; folder: string; primaryOrigin: string }
  | MirrorRefusal;

/**
 * Makes this host a mirror of the library's primary: pairs with the primary as any device does,
 * makes a folder for its copy, and records both. The host then has to open its library again.
 */
export async function becomeMirror(options: BecomeMirrorOptions): Promise<BecomeMirrorResult> {
  const { db, host } = options;
  const location = await checkLocation(options);
  if (location.kind === 'error') {
    return location;
  }
  const primary = await pairWithPrimary(options);
  if (primary.kind === 'error') {
    return primary;
  }
  const { libraryId, source } = primary;
  const folder = path.join(location.path, options.folderName);
  const problem = await takeFolder(folder, { libraryId, mirrorHostId: host.hostId });
  if (problem !== null) {
    return refuse(409, problem);
  }
  const volume = await readVolumeIdentity(folder);
  runHostTransaction(db, () => {
    updateHostLibraryRoot(db, {
      libraryId,
      libraryRootFileId: volume.rootFileId,
      libraryRootPath: folder,
      libraryVolumeId: volume.volumeId,
    });
    updateHostRole(db, 'mirror');
    saveMirrorSource(db, source);
  });
  return { folder, kind: 'ok', primaryOrigin: source.origin };
}

/** Finds the location, which must be on this host's own disks: a share's files aren't its own. */
async function checkLocation(
  options: BecomeMirrorOptions,
): Promise<{ kind: 'ok'; path: string } | MirrorRefusal> {
  const location = await validateLibraryRootPath(options.location, {
    allowedRoots: options.allowedRoots,
  });
  if (location.kind === 'ok' && (await isOnNetworkShare(location.path))) {
    return refuse(409, 'A mirror needs a folder on this host’s own disks, not on a network share.');
  }
  return location;
}

/** Makes `folder` and takes it for this mirror, or says why it can't. */
async function takeFolder(folder: string, identity: MirrorIdentity): Promise<string | null> {
  try {
    const isTaken = await claimMirrorFolder(folder, identity);
    return isTaken
      ? null
      : `There is already a folder with files in it at ${folder}. Choose another place for the copy.`;
  } catch (error) {
    return `Couldn’t make the folder ${folder}: ${errorMessage(error)}`;
  }
}
