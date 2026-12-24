import { authorizeRequestDevice } from '#auth/devices';
import type { HostLibraryRuntime } from '#library/host-library';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import type { HostRouteContext } from '#server/routes/router';
import type { SyncServerRequest, SyncServerResponse } from '@prism/sync';

// What many routes need before they start. Each answers the request itself when it is missing, and
// returns `null` or `false`, so the route only has to stop.

/** Whether `request` uses one of `methods`, the only ones the route has; answers `405` if not. */
export function requireMethod(
  request: SyncServerRequest,
  response: SyncServerResponse,
  methods: readonly string[],
): boolean {
  if (!methods.includes(request.method)) {
    response.sendError(405, 'Method not allowed.');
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
