import type { DeviceMutationResult } from '#auth/devices';
import type { ControlRouteContext } from '#control/control-route-context';
import { readControlJsonBody, sendControlError, sendControlJson } from '#control/http-io';
import { ControlResetOwnershipRequestSchema, HOST_CONTROL_PATHS } from '#control/types';
import { browseHostFolders } from '#disk/browse-folders';
import {
  OpenPairingWindowRequestSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '#server/api-schemas';
import { PersistedHostSettingsSchema } from '#settings';
import { HostFolderBrowseRequestSchema } from '@prism/sync';
import type { IncomingMessage, ServerResponse } from 'node:http';

const CONTROL_DEVICE_ACTION_PATTERN =
  /^\/control\/devices\/(?<deviceId>[^/]+)\/(?<action>name|role|revoke)$/u;

async function handlePairingWindowControlRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method === 'POST') {
    const body = await readControlJsonBody(req, OpenPairingWindowRequestSchema);
    if (body.kind !== 'ok') {
      sendControlError(res, body.status, body.message);
      return;
    }
    const opened = context.openPairingWindow({
      role: body.value.role,
      ttlMs: body.value.ttlMs,
    });
    sendControlJson(res, 201, opened);
    return;
  }
  if (req.method === 'DELETE') {
    const closed = context.closePairingWindow();
    sendControlJson(res, 200, { closed });
    return;
  }
  sendControlError(res, 405, 'Method not allowed.');
}

function sendDeviceMutation(res: ServerResponse, outcome: DeviceMutationResult): void {
  if (outcome.kind !== 'ok') {
    sendControlError(res, outcome.status, outcome.message);
    return;
  }
  sendControlJson(res, 200, { device: outcome.device });
}

async function handleDeviceActionControlRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const match = CONTROL_DEVICE_ACTION_PATTERN.exec(pathname);
  if (!match?.groups?.deviceId || !match.groups.action) {
    return false;
  }

  let deviceId: string;
  try {
    deviceId = decodeURIComponent(match.groups.deviceId);
  } catch {
    sendControlError(res, 400, 'Malformed device ID in request path.');
    return true;
  }

  const action = match.groups.action as 'name' | 'revoke' | 'role';
  if (action === 'name' && req.method === 'PUT') {
    const body = await readControlJsonBody(req, RenameDeviceRequestSchema);
    if (body.kind !== 'ok') {
      sendControlError(res, body.status, body.message);
      return true;
    }
    sendDeviceMutation(res, context.renameDevice({ deviceId, name: body.value.name }));
    return true;
  }

  if (action === 'role' && req.method === 'PUT') {
    const body = await readControlJsonBody(req, UpdateDeviceRoleRequestSchema);
    if (body.kind !== 'ok') {
      sendControlError(res, body.status, body.message);
      return true;
    }
    sendDeviceMutation(res, context.updateDeviceRole({ deviceId, role: body.value.role }));
    return true;
  }

  if (action === 'revoke' && req.method === 'POST') {
    sendDeviceMutation(res, context.revokeDevice(deviceId));
    return true;
  }

  sendControlError(res, 405, 'Method not allowed.');
  return true;
}

type ExactControlHandler = (
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void> | void;

function requireMethod(req: IncomingMessage, res: ServerResponse, expected: string): boolean {
  if (req.method === expected) {
    return true;
  }
  sendControlError(res, 405, 'Method not allowed.');
  return false;
}

async function handleStatusRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (requireMethod(req, res, 'GET')) {
    sendControlJson(res, 200, await context.getFreshStatus());
  }
}

function handleLogsRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (requireMethod(req, res, 'GET')) {
    sendControlJson(res, 200, { entries: context.logBuffer.entries() });
  }
}

async function handleEventsRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (requireMethod(req, res, 'GET')) {
    context.events.attach(req, res, await context.getFreshStatus());
  }
}

async function handleResetOwnershipRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, ControlResetOwnershipRequestSchema, {
    allowEmpty: true,
  });
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  sendControlJson(res, 200, context.resetOwnership(body.value.ttlMs));
}

async function handleFoldersBrowseRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, HostFolderBrowseRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  const result = await browseHostFolders(body.value.path, {
    allowedRoots: context.allowedBrowseRoots,
  });
  if (result.kind !== 'ok') {
    sendControlError(res, result.status, result.message);
    return;
  }
  sendControlJson(res, 200, result.response);
}

async function handleLibraryRootRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'PUT')) {
    return;
  }
  const body = await readControlJsonBody(req, SetLibraryRootRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  const result = await context.configureLibraryRoot(body.value.path);
  if (result.kind !== 'ok') {
    sendControlError(res, result.status, result.message);
    return;
  }
  sendControlJson(res, 200, {
    libraryId: result.libraryId,
    libraryRootPath: result.libraryRootPath,
  });
}

async function handleSettingsRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'PUT')) {
    return;
  }
  const body = await readControlJsonBody(req, PersistedHostSettingsSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  sendControlJson(res, 200, await context.updateSettings(body.value));
}

async function handleThumbnailsRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'DELETE')) {
    return;
  }
  if (!(await context.clearThumbnails())) {
    sendControlError(res, 409, 'No library is open, so there are no thumbnails to clear.');
    return;
  }
  sendControlJson(res, 200, { cleared: true });
}

function handleShutdownRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  res.once('finish', () => {
    context.requestShutdown();
  });
  sendControlJson(res, 202, { shuttingDown: true });
}

const EXACT_CONTROL_ROUTES: Readonly<Record<string, ExactControlHandler>> = {
  [HOST_CONTROL_PATHS.events]: handleEventsRoute,
  [HOST_CONTROL_PATHS.foldersBrowse]: handleFoldersBrowseRoute,
  [HOST_CONTROL_PATHS.libraryRoot]: handleLibraryRootRoute,
  [HOST_CONTROL_PATHS.logs]: handleLogsRoute,
  [HOST_CONTROL_PATHS.pairingWindow]: handlePairingWindowControlRoute,
  [HOST_CONTROL_PATHS.resetOwnership]: handleResetOwnershipRoute,
  [HOST_CONTROL_PATHS.settings]: handleSettingsRoute,
  [HOST_CONTROL_PATHS.shutdown]: handleShutdownRoute,
  [HOST_CONTROL_PATHS.status]: handleStatusRoute,
  [HOST_CONTROL_PATHS.thumbnails]: handleThumbnailsRoute,
};

/** Dispatches one authenticated loopback control API request. */
export async function handleControlRequest(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  const exactHandler = EXACT_CONTROL_ROUTES[pathname];
  if (exactHandler) {
    await exactHandler(context, req, res);
    return;
  }
  if (await handleDeviceActionControlRoute(context, req, res, pathname)) {
    return;
  }
  sendControlError(res, 404, 'Not found.');
}
