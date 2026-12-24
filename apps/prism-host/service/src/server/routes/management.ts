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
import { requireMethod, requireSuccess } from '#server/routes/guards';
import type { HostRouteContext, OwnerRequest, OwnerResponse } from '#server/routes/router';
import { API_VERSION_HEADERS, HostFolderBrowseRequestSchema } from '@prism/sync';

// What an owner can change about the host's devices and its library's folder. The network's server
// and the control server both answer with these routes, and each has already checked who asks: an
// owner's device, or someone at the computer. The routes themselves check nobody.

/** The end of the path of a change to one device, such as `/devices/mac-1/name`. */
const DEVICE_CHANGE_PATTERN = /\/devices\/(?<deviceId>[^/]+)\/(?<action>name|role|revoke)$/u;

type DeviceAction = 'name' | 'role' | 'revoke';

/** The one method each change to a device is asked for with. */
const DEVICE_ACTION_METHODS: Record<DeviceAction, string> = {
  name: 'PUT',
  revoke: 'POST',
  role: 'PUT',
};

/** `POST` opens a pairing window, and `DELETE` closes the one that is open. */
export async function handlePairingWindowRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['POST', 'DELETE'])) {
    return;
  }
  if (request.method === 'POST') {
    const wanted = await request.readJson(OpenPairingWindowRequestSchema);
    response.sendJson(201, openPairingWindow(context, wanted), API_VERSION_HEADERS);
    return;
  }
  response.sendJson(200, { closed: closePairingWindow(context) }, API_VERSION_HEADERS);
}

/** `GET` lists the paired devices. */
export function handleDevicesListRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): void {
  if (requireMethod(request, response, ['GET'])) {
    response.sendJson(200, { devices: listHostPairedDevices(context.db) }, API_VERSION_HEADERS);
  }
}

/** `…/devices/:deviceId/{name,role,revoke}`: changes one device. */
export async function handleDeviceChangeRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  const match = DEVICE_CHANGE_PATTERN.exec(request.path);
  if (!match?.groups?.deviceId || !match.groups.action) {
    response.sendError(404, 'Not found.');
    return;
  }
  let deviceId: string;
  try {
    deviceId = decodeURIComponent(match.groups.deviceId);
  } catch {
    response.sendError(400, 'Malformed device ID in request path.');
    return;
  }
  const action = match.groups.action as DeviceAction;
  if (!requireMethod(request, response, [DEVICE_ACTION_METHODS[action]])) {
    return;
  }
  const result = await changeDevice(context, request, { action, deviceId });
  if (requireSuccess(response, result)) {
    response.sendJson(200, { device: result.device }, API_VERSION_HEADERS);
  }
}

async function changeDevice(
  context: HostRouteContext,
  request: OwnerRequest,
  { action, deviceId }: { action: DeviceAction; deviceId: string },
): Promise<DeviceMutationResult> {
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

/** `POST` lists the folders in one of the host's folders, for picking the library's. */
export async function handleBrowseFoldersRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['POST'])) {
    return;
  }
  const body = await request.readJson(HostFolderBrowseRequestSchema);
  const result = await browseHostFolders(body.path, { allowedRoots: context.allowedBrowseRoots });
  if (requireSuccess(response, result)) {
    response.sendJson(200, result.response, API_VERSION_HEADERS);
  }
}

/** `GET` names the library's folder, and `PUT` chooses it. */
export async function handleLibraryRootRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['GET', 'PUT'])) {
    return;
  }
  if (request.method === 'PUT') {
    const { path: folderPath } = await request.readJson(SetLibraryRootRequestSchema);
    const result = await configureHostLibraryRoot({ ...context, folderPath });
    if (!requireSuccess(response, result)) {
      return;
    }
  }
  const { libraryId, libraryRootPath } = context.getHostIdentity();
  response.sendJson(200, { libraryId, libraryRootPath }, API_VERSION_HEADERS);
}
