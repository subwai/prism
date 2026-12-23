import { authorizeRequestDevice } from '#auth/devices';
import type { HostLibraryRuntime } from '#library/host-library';
import { findGonePaths } from '#operations/gone-paths';
import { readLibraryEntriesPage } from '#operations/library-entries-page';
import { streamMirrorFileBytes } from '#operations/mirror-bytes-streamer';
import { readOperationPage } from '#operations/operation-page';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import { findNewestPrimaryRecord, listPrimaryRecords } from '#repositories/primary-records';
import type { HostRouteContext } from '#server/routes';
import {
  FileBytesRequestSchema,
  GonePathsRequestSchema,
  HOST_API_VERSION,
  LibraryEntriesRequestSchema,
  MAX_PRIMARY_RECORDS,
  OperationPageRequestSchema,
  type PrimaryRecordsResponse,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// The operation-log routes of `@prism/sync`'s `protocol/operations.ts`, which mirrors pull from.
// Only a primary keeps a log, and the last primary still gives its log out after an owner moved the
// role, so the mirror taking over can finish. Any paired device may read it, as it names only what
// the catalog already shows.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** The device sending `request`, on a host that has a log, or answers why not. */
function requireLog(
  context: HostRouteContext,
  exchange: { method: string; request: SyncServerRequest; response: SyncServerResponse },
): PairedDeviceRecord | null {
  const { method, request, response } = exchange;
  if (request.method !== method) {
    response.sendError(405, 'Method not allowed.');
    return null;
  }
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'viewer');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'This device isn’t paired with this host.');
    return null;
  }
  // A mirror has the primary's signed records too, but no log of its own.
  const isMirror = context.getHostIdentity().role === 'mirror';
  if (isMirror || findNewestPrimaryRecord(context.db) === null) {
    response.sendError(409, 'Only the library’s primary host keeps an operation log.');
    return null;
  }
  return authorization.device;
}

/**
 * `POST /api/v1/operations`: the entries after the sequence the mirror names, which it says it
 * has applied up to.
 */
export async function handleOperationPageRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const device = requireLog(context, { method: 'POST', request, response });
  if (!device) {
    return;
  }
  const pageRequest = await request.readJson(OperationPageRequestSchema);
  const page = readOperationPage(context.db, {
    deviceId: device.deviceId,
    nowMs: context.nowMs(),
    request: pageRequest,
  });
  response.sendJson(200, page, API_VERSION_HEADERS);
}

/** `GET /api/v1/operations/primary-records`: the library's signed primary records, oldest first. */
export function handlePrimaryRecordsRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): void {
  if (!requireLog(context, { method: 'GET', request, response })) {
    return;
  }
  const answer: PrimaryRecordsResponse = {
    records: listPrimaryRecords(context.db, MAX_PRIMARY_RECORDS).map((stored) => stored.signed),
  };
  response.sendJson(200, answer, API_VERSION_HEADERS);
}

/**
 * `POST /api/v1/operations/bytes`: streams one or more byte slices of a library file for a mirror
 * in 8 MiB background scheduler chunks, throttled while live clients use the disks.
 */
export async function handleOperationBytesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireLog(context, { method: 'POST', request, response })) {
    return;
  }
  const runtime = context.getLibraryRuntime();
  if (!runtime) {
    response.sendError(503, 'The library isn’t open on this host yet.');
    return;
  }
  const body = await request.readJson(FileBytesRequestSchema);
  await streamMirrorFileBytes({
    body,
    library: runtime.library,
    rateLimiter: runtime.mirrorRateLimiter,
    request,
    response,
  });
}

/**
 * `POST /api/v1/operations/entries`: a page of every file and folder in the library, for a mirror
 * that is new or has fallen too far behind the log.
 */
export async function handleLibraryEntriesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const device = requireLog(context, { method: 'POST', request, response });
  if (!device) {
    return;
  }
  const entriesRequest = await request.readJson(LibraryEntriesRequestSchema);
  const runtime = requireCheckedLibrary(context, response);
  if (!runtime) {
    return;
  }
  const page = await readLibraryEntriesPage({
    db: context.db,
    deviceId: device.deviceId,
    nowMs: context.nowMs(),
    request: entriesRequest,
    runtime,
  });
  response.sendJson(200, page, API_VERSION_HEADERS);
}

/**
 * `POST /api/v1/operations/gone-paths`: which of the paths a mirror holds the library no longer
 * has, so the mirror can delete them too.
 */
export async function handleGonePathsRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (!requireLog(context, { method: 'POST', request, response })) {
    return;
  }
  const { paths } = await request.readJson(GonePathsRequestSchema);
  const runtime = requireCheckedLibrary(context, response);
  if (!runtime) {
    return;
  }
  const gone = await findGonePaths(runtime, paths);
  if (gone) {
    response.sendJson(200, { gone }, API_VERSION_HEADERS);
  } else {
    response.sendError(503, 'The primary’s library is offline.');
  }
}

/** The library once its folders were checked, so its catalog lists it all, or answers why not. */
function requireCheckedLibrary(
  context: HostRouteContext,
  response: SyncServerResponse,
): HostLibraryRuntime | null {
  const runtime = context.getLibraryRuntime();
  if (!runtime?.hasCheckedFolders) {
    response.sendError(503, 'The primary is still reading its library.');
    return null;
  }
  return runtime;
}
