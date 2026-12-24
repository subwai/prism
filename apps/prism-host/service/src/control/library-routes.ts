import type { ControlRouteContext } from '#control/control-route-context';
import {
  readControlJsonBody,
  requireMethod,
  sendControlError,
  sendControlJson,
} from '#control/http-io';
import type { ControlHostRoleResponse } from '#control/types';
import { browseHostFolders } from '#disk/browse-folders';
import {
  ApproveMassChangeRequestSchema,
  MakeMirrorAtHostRequestSchema,
  PrimaryAddressAtHostRequestSchema,
  SetLibraryRootRequestSchema,
} from '#server/routes/api-schemas';
import { HostFolderBrowseRequestSchema } from '@prism/sync';
import type { IncomingMessage, ServerResponse } from 'node:http';

// The control API's routes for the host's library: its folder, and the host's role for it.

export async function handleFoldersBrowseRoute(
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

export async function handleLibraryRootRoute(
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

export async function handleMakePrimaryRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const result = await context.makePrimary();
  if (result.kind === 'refused') {
    sendControlError(res, 409, result.reason);
    return;
  }
  const answer: ControlHostRoleResponse = { hostRole: result.hostRole };
  sendControlJson(res, 200, answer);
}

/**
 * `/control/library/mirror`: `GET` says how this mirror's copy is doing, and `POST` makes this host
 * a mirror, with the address of the primary and a code from its pairing window.
 */
export async function handleMirrorRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method === 'GET') {
    const status = context.getMirrorStatus();
    if (status) {
      sendControlJson(res, 200, status);
    } else {
      sendControlError(res, 409, 'This host isn’t a mirror.');
    }
    return;
  }
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, MakeMirrorAtHostRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  const result = await context.makeMirror(body.value);
  if (result.kind === 'error') {
    sendControlError(res, result.status, result.message);
    return;
  }
  const answer: ControlHostRoleResponse = { hostRole: result.hostRole };
  sendControlJson(res, 200, answer);
}

/** `PUT /control/library/mirror/primary-address`: gives this mirror its primary's new address. */
export async function handlePrimaryAddressRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'PUT')) {
    return;
  }
  const body = await readControlJsonBody(req, PrimaryAddressAtHostRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  const result = await context.changePrimaryAddress(body.value.primaryOrigin);
  if (result.kind === 'error') {
    sendControlError(res, result.status, result.message);
    return;
  }
  sendControlJson(res, 200, {});
}

/**
 * `POST /control/library/mirror/approval`: lets the mirror apply the mass change it stopped at.
 * Someone at the host can answer for an owner, as they could also make themselves one.
 */
export async function handleMassChangeApprovalRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, ApproveMassChangeRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  if (!context.approveMassChange(body.value.throughSequence)) {
    sendControlError(res, 409, 'This host isn’t a mirror.');
    return;
  }
  sendControlJson(res, 200, {});
}
