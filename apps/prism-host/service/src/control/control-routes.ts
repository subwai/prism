import type {
  ControlRequest,
  ControlResponse,
  ControlRouteContext,
} from '#control/control-route-context';
import { readControlJson, sendControlError, sendControlJson } from '#control/http-io';
import {
  handleMakePrimaryRoute,
  handleMirrorRoute,
  handlePrimaryAddressRoute,
} from '#control/library-routes';
import { ControlResetOwnershipRequestSchema, HOST_CONTROL_PATHS } from '#control/types';
import { answerBadRequest, requireMethod } from '#server/routes/guards';
import {
  handleBrowseFoldersRoute,
  handleDeviceChangeRoute,
  handleLibraryRootRoute,
  handlePairingWindowRoute,
} from '#server/routes/management';
import { handleMassChangeApprovalRoute } from '#server/routes/mirror';
import { PersistedHostSettingsSchema } from '#settings';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { optional } from 'valibot';

type ControlRoute = (
  context: ControlRouteContext,
  request: ControlRequest,
  response: ControlResponse,
) => Promise<void> | void;

const handleStatusRoute: ControlRoute = async (context, request, response) => {
  if (requireMethod(request, response, ['GET'])) {
    response.sendJson(200, await context.getFreshStatus());
  }
};

const handleLogsRoute: ControlRoute = (context, request, response) => {
  if (requireMethod(request, response, ['GET'])) {
    response.sendJson(200, { entries: context.logBuffer.entries() });
  }
};

const handleEventsRoute: ControlRoute = async (context, request, response) => {
  if (requireMethod(request, response, ['GET'])) {
    context.controlEvents.attach(request.raw, response.raw, await context.getFreshStatus());
  }
};

const handleResetOwnershipRoute: ControlRoute = async (context, request, response) => {
  if (requireMethod(request, response, ['POST'])) {
    const { ttlMs } = await request.readJson(optional(ControlResetOwnershipRequestSchema, {}));
    response.sendJson(200, context.resetOwnership(ttlMs));
  }
};

const handleSettingsRoute: ControlRoute = async (context, request, response) => {
  if (requireMethod(request, response, ['PUT'])) {
    const patch = await request.readJson(PersistedHostSettingsSchema);
    response.sendJson(200, await context.updateSettings(patch));
  }
};

const handleThumbnailsRoute: ControlRoute = async (context, request, response) => {
  if (!requireMethod(request, response, ['DELETE'])) {
    return;
  }
  const library = context.getLibraryRuntime();
  if (!library) {
    response.sendError(409, 'No library is open, so there are no thumbnails to clear.');
    return;
  }
  await library.thumbnails.clear();
  context.logBuffer.info('library', 'Cleared the stored thumbnails.');
  context.onHostStateChanged();
  response.sendJson(200, { cleared: true });
};

const handleShutdownRoute: ControlRoute = (context, request, response) => {
  if (requireMethod(request, response, ['POST'])) {
    response.raw.once('finish', () => context.requestShutdown());
    response.sendJson(202, { shuttingDown: true });
  }
};

const CONTROL_ROUTES: Readonly<Record<string, ControlRoute>> = {
  [HOST_CONTROL_PATHS.events]: handleEventsRoute,
  [HOST_CONTROL_PATHS.foldersBrowse]: handleBrowseFoldersRoute,
  [HOST_CONTROL_PATHS.libraryMirror]: handleMirrorRoute,
  [HOST_CONTROL_PATHS.libraryMirrorApproval]: handleMassChangeApprovalRoute,
  [HOST_CONTROL_PATHS.libraryMirrorPrimaryAddress]: handlePrimaryAddressRoute,
  [HOST_CONTROL_PATHS.libraryPrimary]: handleMakePrimaryRoute,
  [HOST_CONTROL_PATHS.libraryRoot]: handleLibraryRootRoute,
  [HOST_CONTROL_PATHS.logs]: handleLogsRoute,
  [HOST_CONTROL_PATHS.pairingWindow]: handlePairingWindowRoute,
  [HOST_CONTROL_PATHS.resetOwnership]: handleResetOwnershipRoute,
  [HOST_CONTROL_PATHS.settings]: handleSettingsRoute,
  [HOST_CONTROL_PATHS.shutdown]: handleShutdownRoute,
  [HOST_CONTROL_PATHS.status]: handleStatusRoute,
  [HOST_CONTROL_PATHS.thumbnails]: handleThumbnailsRoute,
};

function findControlRoute(pathname: string): ControlRoute | undefined {
  return pathname.startsWith(`${HOST_CONTROL_PATHS.devices}/`)
    ? handleDeviceChangeRoute
    : CONTROL_ROUTES[pathname];
}

/** Answers one request to the control server, which has checked its token. */
export async function handleControlRequest(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  const request: ControlRequest = {
    method: req.method ?? '',
    path: pathname,
    raw: req,
    readJson: (schema) => readControlJson(req, schema),
  };
  const response: ControlResponse = {
    raw: res,
    sendError: (status, message) => sendControlError(res, status, message),
    // The headers some routes give name the network API's version, which this server has none of.
    sendJson: (status, body) => sendControlJson(res, status, body),
  };
  const route = findControlRoute(pathname);
  if (!route) {
    response.sendError(404, 'Not found.');
    return;
  }
  try {
    await route(context, request, response);
  } catch (error) {
    answerBadRequest(response, error);
  }
}
