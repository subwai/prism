import type { LoadedHostIdentity } from '#auth/identity';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { validateLibraryRootPath } from '#disk/path-safety';
import { describeUnreachablePrimary, findAnsweringOrigin } from '#mirror/find-primary';
import { claimMirrorFolder, type MirrorIdentity } from '#mirror/mirror-folder';
import { updateHostLibraryRoot, updateHostRole } from '#repositories/host-identity';
import { saveMirrorSource } from '#repositories/mirror-source';
import { folderLocation, readVolumeIdentity } from '@prism/library';
import { errorMessage } from '@prism/shared';
import { type PairedWithHost, pairWithHost } from '@prism/sync';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

export interface BecomeMirrorOptions {
  /** Folders the library must be inside, or `undefined` for any. */
  allowedRoots?: readonly string[];
  /** The one-time code from the primary's pairing window. */
  code: string;
  db: HostDatabase;
  /** What to call the folder for this host's copy of the library. */
  folderName: string;
  host: LoadedHostIdentity;
  /** The folder on this host to make the copy's folder in. */
  location: string;
  /**
   * The primary's public-key fingerprint, `sha256:<hex>`, or `null` when someone at this host
   * typed in only its address and code. The code then vouches for the key, as it does when any
   * device pairs: pairing fails unless both sides know the code and see the same key.
   */
  primaryKey: string | null;
  /**
   * Where the primary may answer, `https://host:port`, in the order to try. Without its key only
   * the first is tried, as the code must not be used at the wrong host.
   */
  primaryOrigins: readonly string[];
  prismVersion: string;
}

interface Refusal {
  kind: 'error';
  message: string;
  status: number;
}

export type BecomeMirrorResult = { kind: 'ok'; folder: string; primaryOrigin: string } | Refusal;

/**
 * Makes this host a mirror of the library's primary: pairs with the primary as any device does,
 * makes a folder for its copy, and records both. The host then has to open its library again.
 */
export async function becomeMirror(options: BecomeMirrorOptions): Promise<BecomeMirrorResult> {
  const { db, host, primaryKey, primaryOrigins } = options;
  const location = await checkLocation(options);
  if (location.kind === 'error') {
    return location;
  }
  // Found before pairing, so that the one-time code is only ever used at the right address.
  const primaryOrigin =
    primaryKey === null
      ? (primaryOrigins[0] ?? null)
      : await findAnsweringOrigin({ host, primaryKey, primaryOrigins });
  if (primaryOrigin === null) {
    return refuse(502, describeUnreachablePrimary(primaryOrigins));
  }
  let primary: PairedWithHost;
  try {
    primary = await pairWithPrimary(options, primaryOrigin);
  } catch (error) {
    return refuse(502, `Couldn’t pair with the primary: ${errorMessage(error)}`);
  }
  const { hostRole, libraryId } = primary.host.capabilities;
  if (hostRole !== 'primary' || !libraryId) {
    return refuse(409, 'That host isn’t a library’s primary.');
  }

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
    saveMirrorSource(db, { hostKey: primary.hostFingerprint, origin: primaryOrigin });
  });
  return { folder, kind: 'ok', primaryOrigin };
}

function refuse(status: number, message: string): Refusal {
  return { kind: 'error', message, status };
}

/** Finds the location, which must be on this host's own disks: a share's files aren't its own. */
async function checkLocation(
  options: BecomeMirrorOptions,
): Promise<{ kind: 'ok'; path: string } | Refusal> {
  const location = await validateLibraryRootPath(options.location, {
    allowedRoots: options.allowedRoots,
  });
  if (
    location.kind === 'ok' &&
    (await folderLocation(await realpath(location.path))) === 'network'
  ) {
    return refuse(409, 'A mirror needs a folder on this host’s own disks, not on a network share.');
  }
  return location;
}

function pairWithPrimary(options: BecomeMirrorOptions, origin: string): Promise<PairedWithHost> {
  const { code, host, prismVersion } = options;
  return pairWithHost({
    code,
    deviceId: host.hostId,
    deviceName: host.name,
    identity: {
      certificatePem: host.certificatePem,
      fingerprint: host.spkiFingerprint,
      privateKeyPem: host.privateKeyPem,
      publicKeyDer: host.publicKeyDer,
    },
    origin,
    prismVersion,
  });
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
