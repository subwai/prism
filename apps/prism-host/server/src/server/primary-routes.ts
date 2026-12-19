import { authorizeRequestDevice } from '#auth/devices';
import { checkFirstPrimaryRecord, keepFirstPrimaryRecord } from '#auth/primary-records';
import { runHostTransaction } from '#database/open';
import { updateHostRole } from '#repositories/host-identity';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  MakePrimaryRequestSchema,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// Making a host the library's primary, the one host that writes into it, with the first primary
// record an owner's device signed.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Why this host can't be made the library's primary now, or `null` if it can. */
function refusalToMakePrimary(context: HostRouteContext): string | null {
  const { libraryId, role } = context.getHostIdentity();
  if (!libraryId) {
    return 'Choose the library folder on this host first.';
  }
  switch (role) {
    case 'read-only': {
      return null;
    }
    case 'primary': {
      return 'This host is already the library’s primary.';
    }
    case 'mirror': {
      // Moving the primary between hosts is its own, later step, with its own checks.
      return 'A mirror can’t be made the primary here.';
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
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'owner');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'Owner permissions are required for this action.');
    return;
  }
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const { record } = await request.readJson(MakePrimaryRequestSchema);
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
    signer: authorization.device,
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
