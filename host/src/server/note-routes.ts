import { authorizeRequestDevice } from '#auth/devices';
import type { HostNotes } from '#notes/host-notes';
import { receiveNotes } from '#notes/receiving/note-intake';
import { deleteNoteResultsThrough, listNoteResultsAfter } from '#repositories/note-results';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import type { HostRouteContext } from '#server/routes';
import {
  type DeviceRole,
  HOST_API_VERSION,
  MAX_NOTES_REQUEST_BYTES,
  NoteDecisionRequestSchema,
  NoteResultsRequestSchema,
  type NoteResultsResponse,
  type NotesForOwnerResponse,
  PRISM_HEADERS,
  SendNotesRequestSchema,
  type SendNotesResponse,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// The note routes of `@prism/sync`'s `protocol/notes.ts`. Only a primary host takes notes, and
// only from an owner's or a member's device: a viewer's notes are refused. The routes for the
// notes that wait for an owner, and for turning writing back on, are an owner's alone.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** The most results one answer carries; a device asks again for the rest. */
const MAX_RESULTS_PER_ANSWER = 1000;

/** The device sending `request`, if it has `role` at least, on a primary; or answers why not. */
function requirePrimaryDevice(
  context: HostRouteContext,
  exchange: { request: SyncServerRequest; response: SyncServerResponse; role: DeviceRole },
): { device: PairedDeviceRecord; notes: HostNotes } | null {
  const { request, response, role } = exchange;
  if (request.method !== 'POST' && request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return null;
  }
  const authorization = authorizeRequestDevice(context.db, request.peerFingerprint, role);
  if (authorization.kind !== 'authorized') {
    const message =
      role === 'owner'
        ? 'Only an owner can do this.'
        : 'A viewer can’t edit photos; an owner can make this device a member.';
    response.sendError(403, message);
    return null;
  }
  const notes = context.getLibraryRuntime()?.primary?.notes;
  if (!notes) {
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
  const allowed = requirePrimaryDevice(context, { request, response, role: 'member' });
  if (!allowed) {
    return;
  }
  const body = await request.readJson(SendNotesRequestSchema, MAX_NOTES_REQUEST_BYTES);
  const receipts = receiveNotes({
    db: context.db,
    device: allowed.device,
    nowMs: context.nowMs(),
    signedNotes: body.notes,
  });
  allowed.notes.applier.wake();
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
  const allowed = requirePrimaryDevice(context, { request, response, role: 'member' });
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
    waiting: allowed.notes.applier.waitOf(deviceId),
  };
  response.sendJson(200, answer, API_VERSION_HEADERS);
}

/** `GET /api/v1/notes/owner`: whether the host writes, and the notes that wait for an owner. */
export function handleNotesForOwnerRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): void {
  const allowed = requirePrimaryDevice(context, { request, response, role: 'owner' });
  if (!allowed) {
    return;
  }
  const answer: NotesForOwnerResponse = {
    failedDevices: allowed.notes.applier.failedDevices(),
    questions: allowed.notes.applier.ownerQuestions(),
    writing: allowed.notes.writing.state,
  };
  response.sendJson(200, answer, API_VERSION_HEADERS);
}

/** `POST /api/v1/notes/decision`: an owner applies a waiting note, or sets it aside. */
export async function handleNoteDecisionRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const allowed = requirePrimaryDevice(context, { request, response, role: 'owner' });
  if (!allowed) {
    return;
  }
  const decided = allowed.notes.decide(await request.readJson(NoteDecisionRequestSchema));
  switch (decided.kind) {
    case 'recorded': {
      response.sendJson(200, {}, API_VERSION_HEADERS);
      return;
    }
    case 'not-found': {
      response.sendError(404, 'The host holds no such note.');
      return;
    }
    case 'refused': {
      response.sendError(409, decided.reason);
      return;
    }
    default: {
      decided satisfies never;
    }
  }
}

/** `POST /api/v1/notes/writing/resume`: an owner turns the host's writing back on. */
export function handleWritingResumeRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): void {
  const allowed = requirePrimaryDevice(context, { request, response, role: 'owner' });
  if (!allowed) {
    return;
  }
  allowed.notes.writing.resume();
  response.sendJson(200, allowed.notes.writing.state, API_VERSION_HEADERS);
}
