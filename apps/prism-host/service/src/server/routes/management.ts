import { type DeviceMutationResult, listHostPairedDevices } from '#auth/devices';
import { browseHostFolders } from '#disk/browse-folders';
import { configureHostLibraryRoot } from '#server/library-lifecycle';
import {
  changeDeviceRole,
  closePairingWindow,
  openPairingWindow,
  renameDevice,
  revokeDevice,
} from '#server/owner-actions';
import {
  OpenPairingWindowRequestSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '#server/routes/api-schemas';
import { requireOwner } from '#server/routes/guards';
import type { HostRouteContext } from '#server/routes/router';
import {
  API_VERSION_HEADERS,
  HostFolderBrowseRequestSchema,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

const DEVICE_ACTION_PATTERN =
  /^\/api\/v1\/devices\/(?<deviceId>[^/]+)\/(?<action>name|role|revoke)$/u;

type DeviceAction = 'name' | 'role' | 'revoke';

/** The one method each change to a device is asked for with. */
const DEVICE_ACTION_METHODS: Record<DeviceAction, string> = {
  name: 'PUT',
  revoke: 'POST',
  role: 'PUT',
};

/** Handles `POST` and `DELETE` on `/api/v1/pairing/window` (owner-only). */
export async function handlePairingWindowRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireOwner(context, request, response)) {
    return;
  }
  if (request.method === 'POST') {
    const body = await request.readJson(OpenPairingWindowRequestSchema);
    response.sendJson(201, openPairingWindow(context, body), API_VERSION_HEADERS);
    return;
  }
  if (request.method === 'DELETE') {
    const closed = closePairingWindow(context);
    response.sendJson(200, { closed }, API_VERSION_HEADERS);
    return;
  }
  response.sendError(405, 'Method not allowed.');
}

/** Handles `GET /api/v1/devices` (owner-only). */
export function handleDevicesListRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): void {
  if (!requireOwner(context, request, response)) {
    return;
  }
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  response.sendJson(200, { devices: listHostPairedDevices(context.db) }, API_VERSION_HEADERS);
}

/** Handles `/api/v1/devices/:deviceId/{name,role,revoke}` (owner-only); returns true if matched. */
export async function handleDeviceActionRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const match = DEVICE_ACTION_PATTERN.exec(request.path);
  if (!match?.groups?.deviceId || !match.groups.action) {
    return false;
  }

  let deviceId: string;
  try {
    deviceId = decodeURIComponent(match.groups.deviceId);
  } catch {
    response.sendError(400, 'Malformed device ID in request path.');
    return true;
  }

  if (!requireOwner(context, request, response)) {
    return true;
  }

  const outcome = await changeDevice(context, request, {
    action: match.groups.action as DeviceAction,
    deviceId,
  });
  if (!outcome) {
    response.sendError(405, 'Method not allowed.');
  } else if (outcome.kind === 'ok') {
    response.sendJson(200, { device: outcome.device }, API_VERSION_HEADERS);
  } else {
    response.sendError(outcome.status, outcome.message);
  }
  return true;
}

/** Makes the change `request` asks for, or returns `null` if its method isn't the action's. */
async function changeDevice(
  context: HostRouteContext,
  request: SyncServerRequest,
  { action, deviceId }: { action: DeviceAction; deviceId: string },
): Promise<DeviceMutationResult | null> {
  if (request.method !== DEVICE_ACTION_METHODS[action]) {
    return null;
  }
  switch (action) {
    case 'name': {
      const { name } = await request.readJson(RenameDeviceRequestSchema);
      return renameDevice(context, { deviceId, name });
    }
    case 'role': {
      const { role } = await request.readJson(UpdateDeviceRoleRequestSchema);
      return changeDeviceRole(context, { deviceId, role });
    }
    case 'revoke': {
      return revokeDevice(context, deviceId);
    }
    default: {
      return action satisfies never;
    }
  }
}

/** Handles `POST /api/v1/folders/browse` (owner-only). */
export async function handleBrowseFoldersRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireOwner(context, request, response)) {
    return;
  }
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const body = await request.readJson(HostFolderBrowseRequestSchema);
  const result = await browseHostFolders(body.path, {
    allowedRoots: context.allowedBrowseRoots,
  });
  if (result.kind !== 'ok') {
    response.sendError(result.status, result.message);
    return;
  }
  response.sendJson(200, result.response, API_VERSION_HEADERS);
}

/** Handles `GET` and `PUT` on `/api/v1/library/root` (owner-only). */
export async function handleLibraryRootRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireOwner(context, request, response)) {
    return;
  }
  if (request.method === 'GET') {
    const identity = context.getHostIdentity();
    response.sendJson(
      200,
      {
        libraryId: identity.libraryId,
        libraryRootPath: identity.libraryRootPath,
      },
      API_VERSION_HEADERS,
    );
    return;
  }
  if (request.method !== 'PUT') {
    response.sendError(405, 'Method not allowed.');
    return;
  }

  const body = await request.readJson(SetLibraryRootRequestSchema);
  const result = await configureHostLibraryRoot({
    allowedBrowseRoots: context.allowedBrowseRoots,
    db: context.db,
    folderPath: body.path,
    getHostIdentity: context.getHostIdentity,
    getLibraryRuntime: context.getLibraryRuntime,
    logBuffer: context.logBuffer,
    onHostStateChanged: context.onHostStateChanged,
    onLibraryConfigured: context.onLibraryConfigured,
    refreshHostIdentity: context.refreshHostIdentity,
  });
  if (result.kind !== 'ok') {
    response.sendError(result.status, result.message);
    return;
  }
  response.sendJson(
    200,
    {
      libraryId: result.libraryId,
      libraryRootPath: result.libraryRootPath,
    },
    API_VERSION_HEADERS,
  );
}
