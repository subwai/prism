import { authorizeRequestDevice } from '#auth/devices';
import type { NoteApplier } from '#notes/note-applier';
import { receiveNotes } from '#notes/receiving/note-intake';
import { deleteNoteResultsThrough, listNoteResultsAfter } from '#repositories/note-results';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import { requireMethod } from '#server/routes/guards';
import type { HostRouteContext } from '#server/routes/router';
import {
  API_VERSION_HEADERS,
  MAX_NOTES_REQUEST_BYTES,
  NoteResultsRequestSchema,
  type NoteResultsResponse,
  SendNotesRequestSchema,
  type SendNotesResponse,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// The note routes of `@prism/sync`'s `protocol/notes.ts`. Only a primary host takes notes, and
// only from an owner's or a member's device: a viewer's notes are refused.

/** The most results one answer carries; a device asks again for the rest. */
const MAX_RESULTS_PER_ANSWER = 1000;

/** The device sending `request`, if it may edit, on a primary; or answers why not. */
function requirePrimaryDevice(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): { device: PairedDeviceRecord; notes: NoteApplier } | null {
  if (!requireMethod(request, response, ['POST'])) {
    return null;
  }
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, 'member');
  if (authorization.kind !== 'authorized') {
    response.sendError(403, 'A viewer can’t edit photos; an owner can make this device a member.');
    return null;
  }
  const notes = context.getLibraryRuntime()?.primary?.notes;
  // A primary that just stepped down has its library open as a primary's for a moment longer.
  if (!notes || context.getHostIdentity().role !== 'primary') {
    response.sendError(409, 'Only the library’s primary host takes edits.');
    return null;
  }
  return { device: authorization.device, notes };
}

/** `POST /api/v1/notes`: keeps the notes a device sends, and answers for each. */
export async function handleSendNotesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  // Read first: a primary may step down meanwhile, and must keep no note after that.
  const body = await request.readJson(SendNotesRequestSchema, MAX_NOTES_REQUEST_BYTES);
  const allowed = requirePrimaryDevice(context, request, response);
  if (!allowed) {
    return;
  }
  const receipts = receiveNotes({
    db: context.db,
    device: allowed.device,
    nowMs: context.nowMs(),
    signedNotes: body.notes,
  });
  allowed.notes.wake();
  const answer: SendNotesResponse = { receipts };
  response.sendJson(200, answer, API_VERSION_HEADERS);
}

/**
 * `POST /api/v1/notes/results`: the device's results after the sequence number it names, which it
 * says it has up to, and why its next note waits, if one does.
 */
export async function handleNoteResultsRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const allowed = requirePrimaryDevice(context, request, response);
  if (!allowed) {
    return;
  }
  const { afterSequence } = await request.readJson(NoteResultsRequestSchema);
  const { deviceId } = allowed.device;
  deleteNoteResultsThrough(context.db, { deviceId, throughSequence: afterSequence });
  const answer: NoteResultsResponse = {
    results: listNoteResultsAfter(context.db, {
      afterSequence,
      deviceId,
      limit: MAX_RESULTS_PER_ANSWER,
    }),
    waiting: allowed.notes.waitOf(deviceId),
  };
  response.sendJson(200, answer, API_VERSION_HEADERS);
}
