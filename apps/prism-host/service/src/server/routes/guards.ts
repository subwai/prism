import { authorizeRequestDevice } from '#auth/devices';
import type { HostLibraryRuntime } from '#library/host-library';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import type { HostRouteContext, OwnerRequest, OwnerResponse } from '#server/routes/router';
import {
  ProtocolValidationError,
  type SyncServerRequest,
  type SyncServerResponse,
  SyncTransportError,
} from '@prism/sync';

// What many routes need before they go on. Each answers the request itself when it is missing, and
// returns `null` or `false`, so the route only has to stop.

/** Whether `request` uses one of `methods`, the only ones the route has; answers `405` if not. */
export function requireMethod(
  request: Pick<OwnerRequest, 'method'>,
  response: OwnerResponse,
  methods: readonly string[],
): boolean {
  if (!methods.includes(request.method)) {
    response.sendError(405, 'Method not allowed.');
    return false;
  }
  return true;
}

/** Whether what the route did worked; answers with why not if it didn't. */
export function requireSuccess<Success extends { kind: 'ok' }>(
  response: OwnerResponse,
  result: Success | { kind: 'error'; message: string; status: number },
): result is Success {
  if (result.kind === 'error') {
    response.sendError(result.status, result.message);
    return false;
  }
  return true;
}

/** The owner's device that sent `request`, or `null` after answering that only an owner may. */
export function requireOwner(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): PairedDeviceRecord | null {
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'owner');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'Owner permissions are required for this action.');
    return null;
  }
  return authorization.device;
}

/** The open library, or `null` after answering that this host has none yet. */
export function requireLibraryRuntime(
  context: HostRouteContext,
  response: SyncServerResponse,
): HostLibraryRuntime | null {
  const runtime = context.getLibraryRuntime();
  if (!runtime) {
    response.sendError(503, 'No photo library root is configured on this host yet.');
    return null;
  }
  return runtime;
}

/** Answers a request whose body couldn't be read or used. Throws any other `error` again. */
export function answerBadRequest(response: OwnerResponse, error: unknown): void {
  if (error instanceof ProtocolValidationError) {
    response.sendError(400, error.message);
  } else if (error instanceof SyncTransportError) {
    response.sendError(error.status ?? 400, error.message);
  } else {
    throw error;
  }
}
