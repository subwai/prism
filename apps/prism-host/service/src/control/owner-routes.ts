import type { ControlRouteContext } from '#control/control-route-context';
import {
  readControlJsonBody,
  requireMethod,
  sendControlError,
  sendControlJson,
} from '#control/http-io';
import { ApproveMassChangeRequestSchema } from '#server/api-schemas';
import { NoteDecisionRequestSchema } from '@prism/sync';
import type { IncomingMessage, ServerResponse } from 'node:http';

// The control API's routes for what waits for an owner: a mirror that stopped at a mass change, and
// devices' edits a primary holds. Someone at the host can answer for an owner, as they could also
// make themselves one.

const NOT_A_MIRROR = 'This host isn’t a mirror.';
const NOT_THE_PRIMARY = 'Only the library’s primary host takes edits.';

/** `GET /control/library/mirror`: how this mirror's copy is doing. */
export function handleMirrorStatusRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (!requireMethod(req, res, 'GET')) {
    return;
  }
  const status = context.getMirrorStatus();
  if (!status) {
    sendControlError(res, 409, NOT_A_MIRROR);
    return;
  }
  sendControlJson(res, 200, status);
}

/** `POST /control/library/mirror/approval`: lets the mirror apply the mass change it stopped at. */
export async function handleMassChangeApprovalRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, ApproveMassChangeRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  if (!context.approveMassChange(body.value.throughSequence)) {
    sendControlError(res, 409, NOT_A_MIRROR);
    return;
  }
  sendControlJson(res, 200, {});
}

/** `GET /control/notes/owner`: the edits that wait for an owner, and devices whose edits failed. */
export function handleNotesForOwnerRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (!requireMethod(req, res, 'GET')) {
    return;
  }
  const notes = context.getNotes();
  if (!notes) {
    sendControlError(res, 409, NOT_THE_PRIMARY);
    return;
  }
  sendControlJson(res, 200, notes.forOwner);
}

/** `POST /control/notes/decision`: applies a waiting edit, or sets it aside. */
export async function handleNoteDecisionRoute(
  context: ControlRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireMethod(req, res, 'POST')) {
    return;
  }
  const body = await readControlJsonBody(req, NoteDecisionRequestSchema);
  if (body.kind !== 'ok') {
    sendControlError(res, body.status, body.message);
    return;
  }
  const decided = context.getNotes()?.decide(body.value);
  switch (decided?.kind) {
    case undefined: {
      sendControlError(res, 409, NOT_THE_PRIMARY);
      break;
    }
    case 'recorded': {
      sendControlJson(res, 200, {});
      break;
    }
    case 'not-found': {
      sendControlError(res, 404, 'The host holds no such edit.');
      break;
    }
    case 'refused': {
      sendControlError(res, 409, decided.reason);
      break;
    }
    // No default
  }
}
