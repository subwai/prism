import type { LoadedHostIdentity } from '#auth/identity';
import { type HostDatabase, runHostTransaction } from '#database/open';
import { validateLibraryRootPath } from '#disk/path-safety';
import { claimMirrorFolder, type MirrorIdentity } from '#mirror/mirror-folder';
import { updateHostLibraryRoot, updateHostRole } from '#repositories/host-identity';
import { saveMirrorSource } from '#repositories/mirror-source';
import { folderLocation, readVolumeIdentity } from '@prism/library';
import { errorMessage } from '@prism/shared';
import { Http2SyncClient, type PairedWithHost, pairWithHost } from '@prism/sync';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** How long each of the primary's addresses gets to answer. */
const CONNECT_TIMEOUT_MS = 5000;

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
  /** The primary's public-key fingerprint, `sha256:<hex>`. */
  primaryKey: string;
  /** Where the primary may answer, `https://host:port`, in the order to try. */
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
  const { db, host } = options;
  const location = await checkLocation(options);
  if (location.kind === 'error') {
    return location;
  }
  const primaryOrigin = await findAnsweringOrigin(options);
  if (primaryOrigin === null) {
    const tried = options.primaryOrigins.join(', ');
    return refuse(502, `This host can’t reach the primary. It tried ${tried}.`);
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

/**
 * The first of the primary's addresses that answers from here, or `null`. Which one does depends
 * on where this host is: at home the primary's local address, elsewhere its public one. Checked
 * before pairing, so that the one-time code is only ever used at the right address.
 */
async function findAnsweringOrigin(options: BecomeMirrorOptions): Promise<string | null> {
  const { host, primaryKey, primaryOrigins } = options;
  for (const origin of primaryOrigins) {
    try {
      const client = await Http2SyncClient.connect({
        clientIdentity: host,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        mode: { expectedHostFingerprint: primaryKey, kind: 'pinned' },
        origin,
      });
      await client.close();
      return origin;
    } catch {
      // Nothing answers there, or another host does.
    }
  }
  return null;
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
