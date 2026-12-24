import type { MirrorPuller } from '#mirror/mirror-puller';
import { readMirrorStatus } from '#mirror/mirror-status';
import { changePrimaryAddress } from '#mirror/primary/change-primary-address';
import { saveKeptDays } from '#repositories/kept-files-setting';
import { followPrimary } from '#server/follow-primary';
import { makeMirror } from '#server/make-mirror';
import {
  ApproveMassChangeRequestSchema,
  FollowPrimaryRequestSchema,
  KeptDaysRequestSchema,
  MakeMirrorRequestSchema,
  PrimaryAddressRequestSchema,
} from '#server/routes/api-schemas';
import { requireOwner } from '#server/routes/guards';
import type { HostRouteContext } from '#server/routes/router';
import { API_VERSION_HEADERS, type SyncServerRequest, type SyncServerResponse } from '@prism/sync';

// Making a host a mirror of the library's primary, and how the mirror is doing.

/**
 * `/api/v1/library/mirror`: `GET` says how this mirror is doing, and `POST` (owner-only) makes
 * this host a mirror, with a code from the primary's pairing window.
 */
export async function handleMirrorRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  switch (request.method) {
    case 'GET': {
      const puller = requireMirror(context, response);
      if (puller) {
        response.sendJson(200, readMirrorStatus(context.db, puller.problem), API_VERSION_HEADERS);
      }
      break;
    }
    case 'POST': {
      if (requireOwner(context, request, response)) {
        const result = await makeMirror(context, await request.readJson(MakeMirrorRequestSchema));
        if (result.kind === 'error') {
          response.sendError(result.status, result.message);
          return;
        }
        response.sendJson(200, { hostRole: result.hostRole }, API_VERSION_HEADERS);
      }
      break;
    }
    default: {
      response.sendError(405, 'Method not allowed.');
    }
  }
}

/** `POST /api/v1/library/mirror/approval` (owner-only): lets the mirror apply a mass change. */
export async function handleMassChangeApprovalRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  if (!requireOwner(context, request, response)) {
    return;
  }
  const puller = requireMirror(context, response);
  if (!puller) {
    return;
  }
  const { throughSequence } = await request.readJson(ApproveMassChangeRequestSchema);
  puller.approveMassChange(throughSequence);
  response.sendJson(200, readMirrorStatus(context.db, puller.problem), API_VERSION_HEADERS);
}

/**
 * `PUT /api/v1/library/mirror/kept-days` (owner-only): how long the mirror keeps the files it
 * replaces or deletes. Its next check deletes what it has already kept for longer.
 */
export async function handleKeptDaysRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'PUT') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  if (!requireOwner(context, request, response)) {
    return;
  }
  const puller = requireMirror(context, response);
  if (!puller) {
    return;
  }
  const { keptDays } = await request.readJson(KeptDaysRequestSchema);
  saveKeptDays(context.db, keptDays);
  response.sendJson(200, readMirrorStatus(context.db, puller.problem), API_VERSION_HEADERS);
}

/**
 * `PUT /api/v1/library/mirror/primary-address` (owner-only): has the mirror follow its primary at
 * the first of the addresses given that answers; see `changePrimaryAddress`.
 */
export async function handlePrimaryAddressRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'PUT') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  if (!requireOwner(context, request, response)) {
    return;
  }
  const puller = requireMirror(context, response);
  if (!puller) {
    return;
  }
  const { primaryOrigins } = await request.readJson(PrimaryAddressRequestSchema);
  const result = await changePrimaryAddress({
    db: context.db,
    host: context.getHostIdentity(),
    logBuffer: context.logBuffer,
    primaryOrigins,
    puller,
  });
  if (result.kind === 'error') {
    response.sendError(result.status, result.message);
    return;
  }
  response.sendJson(200, readMirrorStatus(context.db, puller.problem), API_VERSION_HEADERS);
}

/**
 * `POST /api/v1/library/mirror/primary` (owner-only): has a mirror, or the library's old primary,
 * follow the host that is the primary now, with a code from its pairing window. The old primary
 * becomes a mirror in the folder it has, which an owner has to have confirmed.
 */
export async function handleFollowPrimaryRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  if (!requireOwner(context, request, response)) {
    return;
  }
  const result = await followPrimary(context, await request.readJson(FollowPrimaryRequestSchema));
  if (result.kind === 'error') {
    response.sendError(result.status, result.message);
    return;
  }
  response.sendJson(200, { hostRole: context.getHostIdentity().role }, API_VERSION_HEADERS);
}

function requireMirror(
  context: HostRouteContext,
  response: SyncServerResponse,
): MirrorPuller | null {
  const puller = context.getLibraryRuntime()?.mirror ?? null;
  if (!puller) {
    response.sendError(409, 'This host isn’t a mirror.');
  }
  return puller;
}
