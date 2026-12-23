import { formatHostActionError } from '#data/hosts/host-formatting';
import {
  type EditsForOwner,
  errorMessage,
  type HostFolderBrowseResult,
  type HostStatusResult,
  type LocalDeviceInfo,
  type MirrorStatus,
  type PairedDeviceInfo,
} from '@prism/shared';

/** Result of loading folders on a Prism Host's own disks. */
export type BrowseFoldersResult =
  | { kind: 'loaded'; data: HostFolderBrowseResult }
  | { kind: 'failed'; error: string };

/** Result of listing devices paired with a Prism Host. */
export type PairedDevicesResult =
  | { kind: 'loaded'; devices: PairedDeviceInfo[] }
  | { kind: 'failed'; error: string };

/** Loads drives or subfolders on `hostId`, returning errors as data so Suspense stays calm. */
export function loadHostFolders(
  hostId: string,
  folderPath: string | null,
): Promise<BrowseFoldersResult> {
  return globalThis.app.hosts.browseFolders(hostId, folderPath).then(
    (data): BrowseFoldersResult => ({ data, kind: 'loaded' }),
    (error: unknown): BrowseFoldersResult => ({ error: errorMessage(error), kind: 'failed' }),
  );
}

/**
 * Fetches live status for `hostId`. Main already turns a host's failures into results; this
 * also turns a failed call itself into one.
 */
export function loadHostStatus(hostId: string): Promise<HostStatusResult> {
  return globalThis.app.hosts
    .getStatus(hostId)
    .catch((error: unknown): HostStatusResult => ({ error: errorMessage(error), kind: 'failed' }));
}

/** Lists devices paired with `hostId`, returning errors as data. */
export function loadPairedDevices(hostId: string): Promise<PairedDevicesResult> {
  return globalThis.app.hosts.listDevices(hostId).then(
    (devices): PairedDevicesResult => ({ devices, kind: 'loaded' }),
    (error: unknown): PairedDevicesResult => ({
      error: formatHostActionError(errorMessage(error)),
      kind: 'failed',
    }),
  );
}

/** Reads this computer's local device identity, returning `null` if unavailable. */
export function loadLocalDevice(): Promise<LocalDeviceInfo | null> {
  return globalThis.app.hosts.localDevice().catch(() => null);
}

/** Result of reading what waits on a primary host for an owner. */
export type EditsForOwnerResult =
  | { kind: 'loaded'; waiting: EditsForOwner }
  | { kind: 'failed'; error: string };

/** Reads what waits on `hostId` for an owner, returning errors as data. */
export function loadEditsForOwner(hostId: string): Promise<EditsForOwnerResult> {
  return globalThis.app.hosts.editsForOwner(hostId).then(
    (waiting): EditsForOwnerResult => ({ kind: 'loaded', waiting }),
    (error: unknown): EditsForOwnerResult => ({
      error: formatHostActionError(errorMessage(error)),
      kind: 'failed',
    }),
  );
}

/** Result of reading how a mirror's copy is doing. */
export type MirrorStatusResult =
  | { kind: 'loaded'; mirror: MirrorStatus }
  | { kind: 'failed'; error: string };

/** Reads how the mirror `hostId` is doing, returning errors as data. */
export function loadMirrorStatus(hostId: string): Promise<MirrorStatusResult> {
  return globalThis.app.hosts.mirrorStatus(hostId).then(
    (mirror): MirrorStatusResult => ({ kind: 'loaded', mirror }),
    (error: unknown): MirrorStatusResult => ({
      error: formatHostActionError(errorMessage(error)),
      kind: 'failed',
    }),
  );
}
