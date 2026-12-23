import { authorizeRequestDevice } from '#auth/devices';
import { becomeMirror } from '#mirror/become-mirror';
import { describeUnreachablePrimary, findAnsweringOrigin } from '#mirror/find-primary';
import { describeMirrorProblem, type MirrorProblem } from '#mirror/mirror-problem';
import type { MirrorPuller } from '#mirror/mirror-puller';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { findMirrorSource, saveMirrorSource } from '#repositories/mirror-source';
import { countMissingFiles } from '#repositories/missing-files';
import {
  ApproveMassChangeRequestSchema,
  MakeMirrorRequestSchema,
  type MirrorStatus,
  PrimaryAddressRequestSchema,
} from '#server/api-schemas';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// Making a host a mirror of the library's primary, and how the mirror is doing.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Whether an owner's device sent `request`, or answers why not. */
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
        response.sendJson(200, statusOf(context, puller), API_VERSION_HEADERS);
      }
      break;
    }
    case 'POST': {
      if (requireOwner(context, request, response)) {
        await makeMirror(context, request, response);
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
  response.sendJson(200, statusOf(context, puller), API_VERSION_HEADERS);
}

/**
 * `PUT /api/v1/library/mirror/primary-address` (owner-only): has the mirror follow its primary at
 * the first of the addresses given that answers. The mirror keeps to the primary it already
 * trusts, by its key, so this can't point it at another host.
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
  const primary = findMirrorSource(context.db);
  if (!puller || !primary) {
    return;
  }
  const { primaryOrigins } = await request.readJson(PrimaryAddressRequestSchema);
  const origin = await findAnsweringOrigin({
    host: context.getHostIdentity(),
    primaryKey: primary.hostKey,
    primaryOrigins,
  });
  if (origin === null) {
    response.sendError(502, describeUnreachablePrimary(primaryOrigins));
    return;
  }
  saveMirrorSource(context.db, { ...primary, origin });
  context.logBuffer?.info('library', `This mirror now follows its primary at ${origin}.`);
  puller.checkAgain();
  response.sendJson(200, statusOf(context, puller), API_VERSION_HEADERS);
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

async function makeMirror(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const wanted = await request.readJson(MakeMirrorRequestSchema);
  const host = context.getHostIdentity();
  if (host.role !== 'read-only') {
    response.sendError(409, `This host is already the library’s ${host.role}.`);
    return;
  }
  const result = await becomeMirror({
    ...wanted,
    allowedRoots: context.allowedBrowseRoots,
    db: context.db,
    host,
    prismVersion: context.prismVersion,
  });
  if (result.kind === 'error') {
    response.sendError(result.status, result.message);
    return;
  }
  const updated = context.refreshHostIdentity();
  await context.onLibraryConfigured(updated);
  context.logBuffer?.info(
    'library',
    `This host now mirrors ${result.primaryOrigin} into ${result.folder}.`,
  );
  context.onHostStateChanged();
  response.sendJson(200, { hostRole: updated.role }, API_VERSION_HEADERS);
}

function statusOf(context: HostRouteContext, puller: MirrorPuller): MirrorStatus {
  const { comparedAtMs, lastApplied } = findMirrorProgress(context.db);
  return {
    hasCompared: comparedAtMs !== null,
    lastApplied: lastApplied && { hash: lastApplied.hash, sequence: lastApplied.sequence },
    missingFiles: countMissingFiles(context.db),
    problem: puller.problem && toProblemOnWire(puller.problem),
  };
}

function toProblemOnWire(problem: MirrorProblem): MirrorStatus['problem'] {
  const isMassChange = problem.kind === 'mass-delete' || problem.kind === 'mass-rewrite';
  return {
    approvableThroughSequence: isMassChange ? problem.throughSequence : null,
    isPrimaryUnreachable: problem.kind === 'unreachable',
    message: describeMirrorProblem(problem),
  };
}
