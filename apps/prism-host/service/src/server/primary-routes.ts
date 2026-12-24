import { authorizeRequestDevice } from '#auth/devices';
import { checkFirstPrimaryRecord } from '#auth/primary-records';
import { promoteMirror } from '#mirror/promote-mirror';
import { stepDown, stepDownIfReplaced } from '#operations/step-down';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import { listPrimaryRecords } from '#repositories/primary-records';
import { becomePrimary, refusalToMakePrimary } from '#server/make-primary';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  MAX_PRIMARY_RECORDS,
  PrimaryRecordRequestSchema,
  type PrimaryRecordsResponse,
  PrimaryRecordsResponseSchema,
  PRISM_HEADERS,
  type SignedPrimaryRecord,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// Making a host the library's primary, the one host that writes into it, and moving that role to a
// mirror, each with a primary record an owner's device signed. And passing those records on.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/**
 * Handles `POST /api/v1/library/primary` (owner-only): makes this host the library's primary,
 * while the library has none, so it starts taking devices' edits and uploads and writing them
 * into the library. The owner's device sends the library's first primary record, signed, which
 * starts the operation log; see `auth/primary-records.ts`. Its library runtime is opened again as
 * a primary's.
 *
 * It also makes a mirror the primary when the old one is gone, by a record that says so; see
 * `promoteMirror`.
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
  if (context.getHostIdentity().role === 'mirror') {
    await handlePromotion(context, { owner, record, response });
    return;
  }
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
  response.sendJson(200, await becomePrimary(context, record), API_VERSION_HEADERS);
}

async function handlePromotion(
  context: HostRouteContext,
  promotion: {
    owner: PairedDeviceRecord;
    record: SignedPrimaryRecord;
    response: SyncServerResponse;
  },
): Promise<void> {
  const { owner, record, response } = promotion;
  const identity = context.getHostIdentity();
  const result = promoteMirror(context.db, {
    hostKey: identity.spkiFingerprint,
    libraryId: identity.libraryId ?? '',
    problem: context.getLibraryRuntime()?.mirror?.problem ?? null,
    signedRecord: record,
    signer: owner,
  });
  if (result.kind !== 'promoted') {
    response.sendError(result.kind === 'bad-record' ? 400 : 409, result.reason);
    return;
  }
  await openForNewRole(context, 'This mirror was made the primary, as the old one is gone.');
  sendHostRole(context, response);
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
  await openForNewRole(context, 'This host is no longer the library’s primary.');
  sendHostRole(context, response);
}

/**
 * Handles `/api/v1/operations/primary-records`, for any paired device. `GET` gives the library's
 * signed primary records, oldest first. `POST` takes them from a mirror that was promoted while
 * this host was gone: if this host is still a primary, it stops. Whoever sends them, they are only
 * believed if the library's owners signed them.
 */
export async function handlePrimaryRecordsRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  switch (request.method) {
    case 'GET': {
      const records = listPrimaryRecords(context.db, MAX_PRIMARY_RECORDS);
      if (records.length === 0) {
        response.sendError(409, 'This host knows of no primary of its library.');
        return;
      }
      const answer: PrimaryRecordsResponse = { records: records.map(({ signed }) => signed) };
      response.sendJson(200, answer, API_VERSION_HEADERS);
      break;
    }
    case 'POST': {
      const { records } = await request.readJson(PrimaryRecordsResponseSchema);
      await takePrimaryRecords(context, records, response);
      break;
    }
    default: {
      response.sendError(405, 'Method not allowed.');
    }
  }
}

async function takePrimaryRecords(
  context: HostRouteContext,
  received: readonly SignedPrimaryRecord[],
  response: SyncServerResponse,
): Promise<void> {
  const identity = context.getHostIdentity();
  if (identity.role === 'primary') {
    const refusal = stepDownIfReplaced(context.db, {
      hostKey: identity.spkiFingerprint,
      libraryId: identity.libraryId ?? '',
      received,
    });
    if (context.refreshHostIdentity().role !== 'primary') {
      await openForNewRole(
        context,
        'Another host was made the library’s primary while this one was gone, so it stopped.',
      );
    }
    if (refusal !== null) {
      response.sendError(409, refusal);
      return;
    }
  }
  sendHostRole(context, response);
}

/** Opens the library again for the role this host was just given, and logs `message`. */
async function openForNewRole(context: HostRouteContext, message: string): Promise<void> {
  await context.onLibraryConfigured(context.refreshHostIdentity());
  context.logBuffer?.info('library', message);
  context.onHostStateChanged();
}

function sendHostRole(context: HostRouteContext, response: SyncServerResponse): void {
  response.sendJson(200, { hostRole: context.getHostIdentity().role }, API_VERSION_HEADERS);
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
