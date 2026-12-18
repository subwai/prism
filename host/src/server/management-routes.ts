import {
  authorizeRequestDevice,
  changeHostPairedDeviceRole,
  listHostPairedDevices,
  renameHostPairedDevice,
  revokeHostPairedDevice,
} from '#auth/devices';
import { closeHostPairingWindow, openHostPairingWindow } from '#auth/pairing-window';
import { browseHostFolders } from '#disk/browse-folders';
import {
  OpenPairingWindowRequestSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '#server/api-schemas';
import { configureHostLibraryRoot } from '#server/library-lifecycle';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  HostFolderBrowseRequestSchema,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};

const DEVICE_ACTION_PATTERN =
  /^\/api\/v1\/devices\/(?<deviceId>[^/]+)\/(?<action>name|role|revoke)$/u;

function sendJson(response: SyncServerResponse, status: number, body: unknown): void {
  response.sendJson(status, body, API_VERSION_HEADERS);
}

function requireOwner(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): boolean {
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'owner');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'Owner permissions are required for this action.');
    return false;
  }
  return true;
}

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
    const opened = openHostPairingWindow(context.pairingState, {
      nowMs: context.nowMs(),
      role: body.role,
      ttlMs: body.ttlMs,
    });
    context.logBuffer?.info('auth', `Opened ${opened.role} pairing window.`);
    context.onHostStateChanged();
    sendJson(response, 201, {
      code: opened.formattedCode,
      expiresAtMs: opened.expiresAtMs,
      maxAttempts: opened.maxAttempts,
      role: opened.role,
    });
    return;
  }
  if (request.method === 'DELETE') {
    const closed = closeHostPairingWindow(context.pairingState, context.nowMs());
    if (closed) {
      context.logBuffer?.info('auth', 'Closed active pairing window.');
      context.onHostStateChanged();
    }
    sendJson(response, 200, { closed });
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
  sendJson(response, 200, { devices: listHostPairedDevices(context.db) });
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

  const action = match.groups.action as 'name' | 'role' | 'revoke';
  if (action === 'name' && request.method === 'PUT') {
    const body = await request.readJson(RenameDeviceRequestSchema);
    const outcome = renameHostPairedDevice(context.db, { deviceId, name: body.name });
    if (outcome.kind !== 'ok') {
      response.sendError(outcome.status, outcome.message);
      return true;
    }
    context.logBuffer?.info('auth', `Renamed device "${outcome.device.name}".`);
    context.onHostStateChanged();
    sendJson(response, 200, { device: outcome.device });
    return true;
  }

  if (action === 'role' && request.method === 'PUT') {
    const body = await request.readJson(UpdateDeviceRoleRequestSchema);
    const outcome = changeHostPairedDeviceRole(context.db, {
      actorRole: 'owner',
      deviceId,
      role: body.role,
    });
    if (outcome.kind !== 'ok') {
      response.sendError(outcome.status, outcome.message);
      return true;
    }
    context.logBuffer?.info(
      'auth',
      `Changed role of "${outcome.device.name}" to ${outcome.device.role}.`,
    );
    context.onHostStateChanged();
    sendJson(response, 200, { device: outcome.device });
    return true;
  }

  if (action === 'revoke' && request.method === 'POST') {
    const outcome = revokeHostPairedDevice(context.db, {
      actorRole: 'owner',
      deviceId,
      nowMs: context.nowMs(),
    });
    if (outcome.kind !== 'ok') {
      response.sendError(outcome.status, outcome.message);
      return true;
    }
    context.logBuffer?.info('auth', `Revoked device "${outcome.device.name}".`);
    context.onHostStateChanged();
    sendJson(response, 200, { device: outcome.device });
    return true;
  }

  response.sendError(405, 'Method not allowed.');
  return true;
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
  sendJson(response, 200, result.response);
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
    sendJson(response, 200, {
      libraryId: identity.libraryId,
      libraryRootPath: identity.libraryRootPath,
    });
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
    logBuffer: context.logBuffer,
    onHostStateChanged: context.onHostStateChanged,
    onLibraryConfigured: context.onLibraryConfigured,
    refreshHostIdentity: context.refreshHostIdentity,
  });
  if (result.kind !== 'ok') {
    response.sendError(result.status, result.message);
    return;
  }
  sendJson(response, 200, {
    libraryId: result.libraryId,
    libraryRootPath: result.libraryRootPath,
  });
}
