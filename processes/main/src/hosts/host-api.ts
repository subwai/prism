import type { HostConnectionPool } from '#hosts/connection-pool';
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
  DeviceRoleSchema,
  HOST_API_PATHS,
  type HostFolderBrowseRequest,
  HostFolderBrowseResponseSchema,
  HostStatusSchema,
  PairedDeviceSchema,
} from '@prism/sync';
import {
  array,
  maxLength,
  minValue,
  nonEmpty,
  number,
  object,
  pipe,
  safeInteger,
  string,
} from 'valibot';

const DEFAULT_MANAGEMENT_TIMEOUT_MS = 10_000;
const MAX_PAIRED_DEVICES = 1024;
const MAX_SHORT_TEXT = 512;

const ShortTextSchema = pipe(string(), nonEmpty(), maxLength(MAX_SHORT_TEXT));
const PositiveIntSchema = pipe(number(), safeInteger(), minValue(1));

/** Versioned management paths on Prism Host beyond the core routes in `@prism/sync`. */
export const HOST_MANAGEMENT_PATHS = {
  devices: '/api/v1/devices',
  libraryRoot: '/api/v1/library/root',
  pairingWindow: '/api/v1/pairing/window',
} as const;

const PairedDevicesListResponseSchema = object({
  devices: pipe(array(PairedDeviceSchema), maxLength(MAX_PAIRED_DEVICES)),
});

const PairingWindowResponseSchema = object({
  code: ShortTextSchema,
  expiresAtMs: PositiveIntSchema,
  maxAttempts: PositiveIntSchema,
  role: DeviceRoleSchema,
});

const SetLibraryRootResponseSchema = object({
  libraryId: ShortTextSchema,
  libraryName: ShortTextSchema,
});

/** Dependencies needed to execute management requests against a paired Prism Host. */
export interface HostApiDeps {
  pool: HostConnectionPool;
  store: HostStore;
  timeoutMs?: number;
}

function devicePath(deviceId: string): string {
  return `${HOST_MANAGEMENT_PATHS.devices}/${encodeURIComponent(deviceId)}`;
}

function deviceRolePath(deviceId: string): string {
  return `${devicePath(deviceId)}/role`;
}

/** Fetches live status from a paired host and updates remembered metadata and public address. */
export async function fetchHostStatus(deps: HostApiDeps, hostId: string): Promise<HostStatusInfo> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body: status } = await deps.pool.withClient(hostId, (client) =>
    client.requestJson({
      method: 'GET',
      path: HOST_API_PATHS.status,
      schema: HostStatusSchema,
      timeoutMs,
    }),
  );

  await deps.store.updateHostMetadata(hostId, {
    displayName: status.name,
    lastConnectedMs: Date.now(),
    libraryId: status.libraryId,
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
      method: 'GET',
      path: HOST_MANAGEMENT_PATHS.devices,
      schema: PairedDevicesListResponseSchema,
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
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.pairingWindow,
      schema: PairingWindowResponseSchema,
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
      method: 'PUT',
      path: devicePath(input.deviceId),
      schema: PairedDeviceSchema,
      timeoutMs,
    }),
  );
  return body;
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
      method: 'PUT',
      path: deviceRolePath(input.deviceId),
      schema: PairedDeviceSchema,
      timeoutMs,
    }),
  );
  return body;
}

/** Revokes a paired device on `hostId` so its key stops working at once (owner only). */
export async function revokeHostDevice(
  deps: HostApiDeps,
  input: RevokePairedDeviceInput,
): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      method: 'DELETE',
      path: devicePath(input.deviceId),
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
  const timeoutMs = deps.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const { body } = await deps.pool.withClient(input.hostId, (client) =>
    client.requestJson({
      body: { path: input.path },
      method: 'PUT',
      path: HOST_MANAGEMENT_PATHS.libraryRoot,
      schema: SetLibraryRootResponseSchema,
      timeoutMs,
    }),
  );

  await deps.store.updateHostMetadata(input.hostId, {
    lastConnectedMs: Date.now(),
    libraryId: body.libraryId,
    libraryName: body.libraryName,
  });

  return {
    hostId: input.hostId,
    libraryId: body.libraryId,
    libraryName: body.libraryName,
  };
}
