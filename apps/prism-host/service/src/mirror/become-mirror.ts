import type { LoadedHostIdentity } from '#auth/identity';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { validateLibraryRootPath } from '#disk/path-safety';
import { claimMirrorFolder } from '#mirror/mirror-folder';
import { updateHostLibraryRoot, updateHostRole } from '#repositories/host-identity';
import { saveMirrorSource } from '#repositories/mirror-source';
import { readVolumeIdentity } from '@prism/library';
import { errorMessage } from '@prism/shared';
import { type PairedWithHost, pairWithHost } from '@prism/sync';

const REFUSED_FOLDER = {
  'not-empty': 'A mirror needs an empty folder, so it never touches files that are already there.',
  'not-found': 'The folder isn’t there.',
  'on-network': 'A mirror needs a folder on this host’s own disks, not on a network share.',
} as const;

export interface BecomeMirrorOptions {
  /** Folders the library must be inside, or `undefined` for any. */
  allowedRoots?: readonly string[];
  /** The one-time code from the primary's pairing window. */
  code: string;
  db: HostDatabase;
  /** An empty folder on this host for its copy of the library. */
  folder: string;
  host: LoadedHostIdentity;
  /** Where to reach the primary, `https://host:port`. */
  primaryOrigin: string;
  prismVersion: string;
}

export type BecomeMirrorResult =
  | { kind: 'ok' }
  | { kind: 'error'; message: string; status: number };

/**
 * Makes this host a mirror of the library's primary: pairs with the primary as any device does,
 * takes the folder for its copy, and records both. The host then has to open its library again.
 */
export async function becomeMirror(options: BecomeMirrorOptions): Promise<BecomeMirrorResult> {
  const { code, db, host, primaryOrigin, prismVersion } = options;
  const folder = await validateLibraryRootPath(options.folder, {
    allowedRoots: options.allowedRoots,
  });
  if (folder.kind !== 'ok') {
    return folder;
  }
  let primary: PairedWithHost;
  try {
    primary = await pairWithHost({
      code,
      deviceId: host.hostId,
      deviceName: host.name,
      identity: {
        certificatePem: host.certificatePem,
        fingerprint: host.spkiFingerprint,
        privateKeyPem: host.privateKeyPem,
        publicKeyDer: host.publicKeyDer,
      },
      origin: primaryOrigin,
      prismVersion,
    });
  } catch (error) {
    const message = `Couldn’t pair with the primary: ${errorMessage(error)}`;
    return { kind: 'error', message, status: 502 };
  }
  const { hostRole, libraryId } = primary.host.capabilities;
  if (hostRole !== 'primary' || !libraryId) {
    return { kind: 'error', message: 'That host isn’t a library’s primary.', status: 409 };
  }

  const claim = await claimMirrorFolder(folder.path, { libraryId, mirrorHostId: host.hostId });
  if (claim.kind === 'refused') {
    return { kind: 'error', message: REFUSED_FOLDER[claim.reason], status: 409 };
  }
  const volume = await readVolumeIdentity(folder.path);
  runHostTransaction(db, () => {
    updateHostLibraryRoot(db, {
      libraryId,
      libraryRootFileId: volume.rootFileId,
      libraryRootPath: folder.path,
      libraryVolumeId: volume.volumeId,
    });
    updateHostRole(db, 'mirror');
    saveMirrorSource(db, { hostKey: primary.hostFingerprint, origin: primaryOrigin });
  });
  return { kind: 'ok' };
}
