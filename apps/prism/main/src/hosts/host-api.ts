import type { HostConnectionPool } from '#hosts/connection/connection-pool';
import type { HostStore } from '#hosts/store';
import type {
  HostFolderBrowseResult,
  HostStatusInfo,
  OpenPairingWindowInput,
  PairedDeviceInfo,
  PairingWindowInfo,
  RenamePairedDeviceInput,
  RevokePairedDeviceInput,
  SetHostLibraryRootInput,
  SetHostLibraryRootResult,
  UpdatePairedDeviceRoleInput,
} from '@prism/shared';
import {
  API_VERSION_HEADERS,
  CHANGE_FOLDER_TIMEOUT_MS,
  deviceNamePath,
  DeviceResponseSchema,
  deviceRevokePath,
  deviceRolePath,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
  type HostFolderBrowseRequest,
  HostFolderBrowseResponseSchema,
  HostStatusSchema,
  type JsonRequestOptions,
  LibraryRootResponseSchema,
  ListDevicesResponseSchema,
  OpenPairingWindowResponseSchema,
} from '@prism/sync';
import path from 'node:path';

/** Dependencies needed to execute management requests against a paired Prism Host. */
export interface HostApiDeps {
  pool: HostConnectionPool;
  store: HostStore;
  timeoutMs?: number;
}

/** How long a request to a host waits, unless the host has to do something long first. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Sends one request to a paired host, and returns the body of its answer. */
export async function askHost<Body>(
  deps: HostApiDeps,
  hostId: string,
  request: Pick<JsonRequestOptions<Body>, 'body' | 'method' | 'path' | 'schema' | 'timeoutMs'>,
): Promise<Body> {
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      timeoutMs: deps.timeoutMs ?? REQUEST_TIMEOUT_MS,
      ...request,
    }),
  );
  return body;
}

function deriveLibraryName(libraryRootPath: string | null, fallbackPath: string): string {
  const candidate = libraryRootPath ?? fallbackPath;
  const trimmed = candidate.replace(/[\\/]+$/u, '');
  const base = path.win32.basename(trimmed);
  return base.length > 0 ? base : candidate;
}

/** Fetches live status from a paired host and updates remembered metadata and public address. */
export async function fetchHostStatus(deps: HostApiDeps, hostId: string): Promise<HostStatusInfo> {
  const status = await askHost(deps, hostId, {
    method: 'GET',
    path: HOST_API_PATHS.status,
    schema: HostStatusSchema,
  });

  await deps.store.updateHostMetadata(hostId, {
    displayName: status.name,
    hostRole: status.role,
    lanMacAddress: status.lanMacAddress ?? undefined,
    lastConnectedMs: Date.now(),
    libraryId: status.libraryId,
    role: status.capabilities.deviceRole,
  });

  if (status.publicAddress !== null) {
    await deps.store.updateHostAddresses(hostId, { public: status.publicAddress });
  }

  return status;
}

/** Lists all paired devices recorded on `hostId`. */
export async function listHostDevices(
  deps: HostApiDeps,
  hostId: string,
): Promise<PairedDeviceInfo[]> {
  const { devices } = await askHost(deps, hostId, {
    method: 'GET',
    path: HOST_MANAGEMENT_PATHS.devices,
    schema: ListDevicesResponseSchema,
  });
  return devices;
}

/** Opens a single-use pairing window on a host for another device (owner only). */
export function openHostPairingWindow(
  deps: HostApiDeps,
  { hostId, role, ttlMs }: OpenPairingWindowInput,
): Promise<PairingWindowInfo> {
  return askHost(deps, hostId, {
    body: { role, ttlMs },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.pairingWindow,
    schema: OpenPairingWindowResponseSchema,
  });
}

/** Closes any active pairing window on `hostId` (owner only). */
export async function closeHostPairingWindow(deps: HostApiDeps, hostId: string): Promise<void> {
  await askHost(deps, hostId, { method: 'DELETE', path: HOST_MANAGEMENT_PATHS.pairingWindow });
}

/** Renames a device paired with a host (owner only). */
export async function renameHostDevice(
  deps: HostApiDeps,
  { deviceId, hostId, name }: RenamePairedDeviceInput,
): Promise<PairedDeviceInfo> {
  const { device } = await askHost(deps, hostId, {
    body: { name },
    method: 'PUT',
    path: deviceNamePath(deviceId),
    schema: DeviceResponseSchema,
  });
  return device;
}

/** Changes the role of a device paired with a host (owner only). */
export async function updateHostDeviceRole(
  deps: HostApiDeps,
  { deviceId, hostId, role }: UpdatePairedDeviceRoleInput,
): Promise<PairedDeviceInfo> {
  const { device } = await askHost(deps, hostId, {
    body: { role },
    method: 'PUT',
    path: deviceRolePath(deviceId),
    schema: DeviceResponseSchema,
  });
  return device;
}

/** Revokes a device paired with a host, so its key stops working at once (owner only). */
export async function revokeHostDevice(
  deps: HostApiDeps,
  { deviceId, hostId }: RevokePairedDeviceInput,
): Promise<void> {
  await askHost(deps, hostId, {
    method: 'POST',
    path: deviceRevokePath(deviceId),
    schema: DeviceResponseSchema,
  });
}

/** Lists folders on `hostId`'s own disks, or root drives when `folderPath` is `null`. */
export function browseHostFolders(
  deps: HostApiDeps,
  hostId: string,
  folderPath: string | null,
): Promise<HostFolderBrowseResult> {
  return askHost(deps, hostId, {
    body: { path: folderPath } satisfies HostFolderBrowseRequest,
    method: 'POST',
    path: HOST_API_PATHS.foldersBrowse,
    schema: HostFolderBrowseResponseSchema,
  });
}

/** Sets the library root folder on `hostId` (owner only) and updates the saved library metadata. */
export async function setHostLibraryRoot(
  deps: HostApiDeps,
  input: SetHostLibraryRootInput,
): Promise<SetHostLibraryRootResult> {
  const body = await askHost(deps, input.hostId, {
    body: { path: input.path },
    method: 'PUT',
    path: HOST_MANAGEMENT_PATHS.libraryRoot,
    schema: LibraryRootResponseSchema,
    timeoutMs: deps.timeoutMs ?? CHANGE_FOLDER_TIMEOUT_MS,
  });
  if (body.libraryId === null) {
    throw new Error('Host did not return a library ID after setting the library root.');
  }

  const libraryName = deriveLibraryName(body.libraryRootPath, input.path);
  await deps.store.updateHostMetadata(input.hostId, {
    lastConnectedMs: Date.now(),
    libraryId: body.libraryId,
    libraryName,
  });

  return {
    hostId: input.hostId,
    libraryId: body.libraryId,
    libraryName,
  };
}
