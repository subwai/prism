import { authorizeRequestDevice } from '#auth/devices';
import {
  checkFirstPrimaryRecord,
  keepFirstPrimaryRecord,
  readNewestPrimaryRecord,
} from '#auth/primary-records';
import { runHostTransaction } from '#database/open';
import { stepDown } from '#operations/step-down';
import { updateHostRole } from '#repositories/host-identity';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  PrimaryRecordRequestSchema,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// Making a host the library's primary, the one host that writes into it, and moving that role to a
// mirror, each with a primary record an owner's device signed.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Why this host can't be made the library's primary now, or `null` if it can. */
function refusalToMakePrimary(context: HostRouteContext): string | null {
  const { libraryId, role } = context.getHostIdentity();
  if (!libraryId) {
    return 'Choose the library folder on this host first.';
  }
  switch (role) {
    case 'read-only': {
      // It was the primary until an owner moved the role.
      return readNewestPrimaryRecord(context.db) && 'Another host is the library’s primary now.';
    }
    case 'primary': {
      return 'This host is already the library’s primary.';
    }
    case 'mirror': {
      // Its primary has to stop first; see `handleMovePrimaryRoute`.
      return 'A mirror takes over once its primary hands it the role.';
    }
    default: {
      return role satisfies never;
    }
  }
}

/**
 * Handles `POST /api/v1/library/primary` (owner-only): makes this host the library's primary,
 * while the library has none, so it starts taking devices' edits and uploads and writing them
 * into the library. The owner's device sends the library's first primary record, signed, which
 * starts the operation log; see `auth/primary-records.ts`. Its library runtime is opened again as
 * a primary's.
 */
export async function handleMakePrimaryRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const owner = requireOwnerPost(context, request, response);
  if (!owner) {
    return;
  }
  const { record } = await request.readJson(PrimaryRecordRequestSchema);
  const refusal = refusalToMakePrimary(context);
  if (refusal) {
    response.sendError(409, refusal);
    return;
  }
  const identity = context.getHostIdentity();
  const check = checkFirstPrimaryRecord({
    hostKey: identity.spkiFingerprint,
    libraryId: identity.libraryId ?? '',
    signedRecord: record,
    signer: owner,
  });
  if (check.kind === 'refused') {
    response.sendError(400, check.reason);
    return;
  }
  runHostTransaction(context.db, () => {
    keepFirstPrimaryRecord(context.db, { recordHash: check.recordHash, signedRecord: record });
    updateHostRole(context.db, 'primary');
  });
  const updated = context.refreshHostIdentity();
  await context.onLibraryConfigured(updated);
  context.onHostStateChanged();
  response.sendJson(200, { hostRole: updated.role }, API_VERSION_HEADERS);
}

/**
 * Handles `POST /api/v1/library/primary/move` (owner-only): this primary stops writing, for the
 * mirror that the record an owner's device signed names to take over. It answers 409 while the
 * mirror would lack a change, to be asked again.
 */
export async function handleMovePrimaryRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const owner = requireOwnerPost(context, request, response);
  if (!owner) {
    return;
  }
  const { record } = await request.readJson(PrimaryRecordRequestSchema);
  const identity = context.getHostIdentity();
  const primary = context.getLibraryRuntime()?.primary;
  if (identity.role !== 'primary' || !primary) {
    response.sendError(409, 'This host isn’t the library’s primary.');
    return;
  }
  const result = stepDown(context.db, {
    hostKey: identity.spkiFingerprint,
    libraryId: identity.libraryId ?? '',
    outsideChangesWaiting: primary.outsideChanges.bufferedCount,
    signedRecord: record,
    signer: owner,
  });
  if (result.kind !== 'stepped-down') {
    response.sendError(result.kind === 'bad-record' ? 400 : 409, result.reason);
    return;
  }
  const updated = context.refreshHostIdentity();
  await context.onLibraryConfigured(updated);
  context.logBuffer?.info('library', 'This host is no longer the library’s primary.');
  context.onHostStateChanged();
  response.sendJson(200, { hostRole: updated.role }, API_VERSION_HEADERS);
}

/** The owner's device sending `request`, a `POST`, or answers why not. */
function requireOwnerPost(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): PairedDeviceRecord | null {
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'owner');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'Owner permissions are required for this action.');
    return null;
  }
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return null;
  }
  return authorization.device;
}
