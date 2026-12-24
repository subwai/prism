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
  deviceNamePath,
  DeviceResponseSchema,
  deviceRevokePath,
  deviceRolePath,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
  type HostFolderBrowseRequest,
  HostFolderBrowseResponseSchema,
  HostStatusSchema,
  LibraryRootResponseSchema,
  ListDevicesResponseSchema,
  OpenPairingWindowResponseSchema,
} from '@prism/sync';
import path from 'node:path';

const DEFAULT_MANAGEMENT_TIMEOUT_MS = 10_000;
/** For a new library folder, which a primary first checks for every file of the library. */
const CHANGE_FOLDER_TIMEOUT_MS = 30 * 60_000;

/** Dependencies needed to execute management requests against a paired Prism Host. */
export interface HostApiDeps {
  pool: HostConnectionPool;
  store: HostStore;
  timeoutMs?: number;
}

function deriveLibraryName(libraryRootPath: string | null, fallbackPath: string): string {
  const candidate = libraryRootPath ?? fallbackPath;
  const trimmed = candidate.replace(/[\\/]+$/u, '');
  const base = path.win32.basename(trimmed);
  return base.length > 0 ? base : candidate;
}

/** Fetches live status from a paired host and updates remembered metadata and public address. */
export async function fetchHostStatus(deps: HostApiDeps, hostId: string): Promise<HostStatusInfo> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body: status } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'GET',
      path: HOST_API_PATHS.status,
      schema: HostStatusSchema,
      timeoutMs,
    }),
  );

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
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'GET',
      path: HOST_MANAGEMENT_PATHS.devices,
      schema: ListDevicesResponseSchema,
      timeoutMs,
    }),
  );
  return body.devices;
}

/** Opens a single-use pairing window on `hostId` for another device (owner only). */
export async function openHostPairingWindow(
  deps: HostApiDeps,
  input: OpenPairingWindowInput,
): Promise<PairingWindowInfo> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const payload =
    input.ttlMs === undefined ? { role: input.role } : { role: input.role, ttlMs: input.ttlMs };
  const { body } = await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: payload,
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.pairingWindow,
      schema: OpenPairingWindowResponseSchema,
      timeoutMs,
    }),
  );
  return body;
}

/** Closes any active pairing window on `hostId` (owner only). */
export async function closeHostPairingWindow(deps: HostApiDeps, hostId: string): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'DELETE',
      path: HOST_MANAGEMENT_PATHS.pairingWindow,
      timeoutMs,
    }),
  );
}

/** Renames a paired device on `hostId` (owner only). */
export async function renameHostDevice(
  deps: HostApiDeps,
  input: RenamePairedDeviceInput,
): Promise<PairedDeviceInfo> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body } = await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { name: input.name },
      headers: API_VERSION_HEADERS,
      method: 'PUT',
      path: deviceNamePath(input.deviceId),
      schema: DeviceResponseSchema,
      timeoutMs,
    }),
  );
  return body.device;
}

/** Changes a paired device's role on `hostId` (owner only). */
export async function updateHostDeviceRole(
  deps: HostApiDeps,
  input: UpdatePairedDeviceRoleInput,
): Promise<PairedDeviceInfo> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body } = await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { role: input.role },
      headers: API_VERSION_HEADERS,
      method: 'PUT',
      path: deviceRolePath(input.deviceId),
      schema: DeviceResponseSchema,
      timeoutMs,
    }),
  );
  return body.device;
}

/** Revokes a paired device on `hostId` so its key stops working at once (owner only). */
export async function revokeHostDevice(
  deps: HostApiDeps,
  input: RevokePairedDeviceInput,
): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: deviceRevokePath(input.deviceId),
      schema: DeviceResponseSchema,
      timeoutMs,
    }),
  );
}

/** Lists folders on `hostId`'s own disks, or root drives when `folderPath` is `null`. */
export async function browseHostFolders(
  deps: HostApiDeps,
  hostId: string,
  folderPath: string | null,
): Promise<HostFolderBrowseResult> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const requestBody: HostFolderBrowseRequest = { path: folderPath };
  const { body } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      body: requestBody,
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_API_PATHS.foldersBrowse,
      schema: HostFolderBrowseResponseSchema,
      timeoutMs,
    }),
  );
  return body;
}

/** Sets the library root folder on `hostId` (owner only) and updates the saved library metadata. */
export async function setHostLibraryRoot(
  deps: HostApiDeps,
  input: SetHostLibraryRootInput,
): Promise<SetHostLibraryRootResult> {
  const timeoutMs = deps.timeoutMs ?? CHANGE_FOLDER_TIMEOUT_MS;
  const { body } = await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { path: input.path },
      headers: API_VERSION_HEADERS,
      method: 'PUT',
      path: HOST_MANAGEMENT_PATHS.libraryRoot,
      schema: LibraryRootResponseSchema,
      timeoutMs,
    }),
  );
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
