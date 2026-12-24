import type { MirrorPuller } from '#mirror/mirror-puller';
import { readMirrorStatus } from '#mirror/mirror-status';
import { changePrimaryAddress } from '#mirror/primary/change-primary-address';
import { saveKeptDays } from '#repositories/kept-files-setting';
import { followPrimary } from '#server/follow-primary';
import { makeMirror, type WantedMirror } from '#server/make-mirror';
import {
  ApproveMassChangeRequestSchema,
  FollowPrimaryRequestSchema,
  KeptDaysRequestSchema,
  MakeMirrorRequestSchema,
  PrimaryAddressRequestSchema,
} from '#server/routes/api-schemas';
import { requireMethod, requireOwner, requireSuccess } from '#server/routes/guards';
import type { HostRouteContext, OwnerRequest, OwnerResponse } from '#server/routes/router';
import { API_VERSION_HEADERS, type SyncServerRequest, type SyncServerResponse } from '@prism/sync';

// Making a host a mirror of the library's primary, and how the mirror is doing. As in
// `management.ts`, a route that takes an `OwnerRequest` leaves checking who asks to its server.

/**
 * `/api/v1/library/mirror`: `GET` says how this mirror is doing, to any paired device, and `POST`
 * (owner-only) makes this host a mirror, with a code from the primary's pairing window.
 */
export async function handleMirrorRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['GET', 'POST'])) {
    return;
  }
  if (request.method === 'GET') {
    sendMirrorStatus(context, response);
  } else if (requireOwner(context, request, response)) {
    await makeMirrorAndAnswer(context, response, await request.readJson(MakeMirrorRequestSchema));
  }
}

/** Makes this host the mirror `wanted`, and answers with its new role. */
export async function makeMirrorAndAnswer(
  context: HostRouteContext,
  response: OwnerResponse,
  wanted: WantedMirror,
): Promise<void> {
  const result = await makeMirror(context, wanted);
  if (requireSuccess(response, result)) {
    response.sendJson(200, { hostRole: result.hostRole }, API_VERSION_HEADERS);
  }
}

/** `POST` lets the mirror apply the mass change it stopped at. */
export async function handleMassChangeApprovalRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['POST'])) {
    return;
  }
  const mirror = requireMirror(context, response);
  if (mirror) {
    const { throughSequence } = await request.readJson(ApproveMassChangeRequestSchema);
    mirror.approveMassChange(throughSequence);
    sendMirrorStatus(context, response);
  }
}

/**
 * `PUT` chooses how long the mirror keeps the files it replaces or deletes. Its next check deletes
 * what it has already kept for longer.
 */
export async function handleKeptDaysRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['PUT'])) {
    return;
  }
  if (requireMirror(context, response)) {
    const { keptDays } = await request.readJson(KeptDaysRequestSchema);
    saveKeptDays(context.db, keptDays);
    sendMirrorStatus(context, response);
  }
}

/** `PUT` gives the mirror the addresses its primary may answer at now. */
export async function handlePrimaryAddressRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (requireMethod(request, response, ['PUT'])) {
    const { primaryOrigins } = await request.readJson(PrimaryAddressRequestSchema);
    await changeAddressAndAnswer(context, response, primaryOrigins);
  }
}

/**
 * Has the mirror follow its primary at the first of `primaryOrigins` that answers, and answers
 * with how the mirror is doing.
 */
export async function changeAddressAndAnswer(
  context: HostRouteContext,
  response: OwnerResponse,
  primaryOrigins: readonly string[],
): Promise<void> {
  const puller = requireMirror(context, response);
  if (!puller) {
    return;
  }
  const result = await changePrimaryAddress({
    db: context.db,
    host: context.getHostIdentity(),
    logBuffer: context.logBuffer,
    primaryOrigins,
    puller,
  });
  if (requireSuccess(response, result)) {
    sendMirrorStatus(context, response);
  }
}

/**
 * `POST` has a mirror, or the library's old primary, follow the host that is the primary now, with
 * a code from its pairing window. The old primary becomes a mirror in the folder it has, which an
 * owner has to have confirmed.
 */
export async function handleFollowPrimaryRoute(
  context: HostRouteContext,
  request: OwnerRequest,
  response: OwnerResponse,
): Promise<void> {
  if (!requireMethod(request, response, ['POST'])) {
    return;
  }
  const result = await followPrimary(context, await request.readJson(FollowPrimaryRequestSchema));
  if (requireSuccess(response, result)) {
    response.sendJson(200, { hostRole: context.getHostIdentity().role }, API_VERSION_HEADERS);
  }
}

/** Answers with how this mirror is doing, or that this host isn't one. */
export function sendMirrorStatus(context: HostRouteContext, response: OwnerResponse): void {
  const mirror = requireMirror(context, response);
  if (mirror) {
    response.sendJson(200, readMirrorStatus(context.db, mirror.problem), API_VERSION_HEADERS);
  }
}

function requireMirror(context: HostRouteContext, response: OwnerResponse): MirrorPuller | null {
  const mirror = context.getLibraryRuntime()?.mirror ?? null;
  if (!mirror) {
    response.sendError(409, 'This host isn’t a mirror.');
  }
  return mirror;
}
