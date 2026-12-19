import { formatHostActionError } from '#data/hosts/host-formatting';
import {
  type EditsForOwner,
  errorMessage,
  type HostFolderBrowseResult,
  type HostStatusInfo,
  type LocalDeviceInfo,
  type PairedDeviceInfo,
} from '@prism/shared';

/** Result of loading folders on a Prism Host's own disks. */
export type BrowseFoldersResult =
  | { kind: 'loaded'; data: HostFolderBrowseResult }
  | { kind: 'failed'; error: string };

/** Result of fetching live status for a paired Prism Host. */
export type HostStatusResult =
  | { kind: 'online'; status: HostStatusInfo }
  | { kind: 'offline'; error: string };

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

/** Fetches live status for `hostId`, returning an offline result if the host cannot be reached. */
export function loadHostStatus(hostId: string): Promise<HostStatusResult> {
  return globalThis.app.hosts.getStatus(hostId).then(
    (status): HostStatusResult => ({ kind: 'online', status }),
    (error: unknown): HostStatusResult => ({ error: errorMessage(error), kind: 'offline' }),
  );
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
