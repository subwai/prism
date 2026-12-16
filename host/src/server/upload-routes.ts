import { authorizeRequestDevice } from '#auth/devices';
import type { HostRouteContext } from '#server/routes';
import {
  HOST_API_VERSION,
  isCheckableContentHash,
  parseUploadPath,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
  type UploadName,
} from '@prism/sync';

// `GET /api/v1/uploads/<hash>/<size>` says how much of an upload the host has, and `POST` to the
// same path sends more of it, from the offset in `x-prism-upload-offset`; see
// `@prism/sync`'s `protocol/uploads.ts`. Only a primary host takes uploads, and only from an
// owner's or member's device.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** Handles the upload routes; returns `false` for any other path. */
export async function handleUploadRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const parsed = parseUploadPath(request.path);
  if (parsed.kind === 'not-an-upload') {
    return false;
  }
  try {
    if (parsed.kind === 'invalid') {
      response.sendError(400, parsed.reason);
    } else {
      await answerUpload(context, { request, response, upload: parsed.upload });
    }
  } finally {
    // Bytes of a request answered without them, such as one sent from the wrong offset.
    request.stream.resume();
  }
  return true;
}

async function answerUpload(
  context: HostRouteContext,
  exchange: { request: SyncServerRequest; response: SyncServerResponse; upload: UploadName },
): Promise<void> {
  const { request, response, upload } = exchange;
  if (authorizeRequestDevice(context.db, request.peerFingerprint, 'member').kind !== 'authorized') {
    response.sendError(403, 'A viewer can’t add photos; an owner can make this device a member.');
    return;
  }
  const runtime = context.getLibraryRuntime();
  const primary = runtime?.primary;
  if (!runtime || !primary) {
    response.sendError(409, 'Only the library’s primary host takes uploads.');
    return;
  }
  if (primary.notes.writing.isPaused) {
    response.sendError(
      409,
      'The host has stopped writing into the library until an owner turns it back on.',
    );
    return;
  }
  if (!isCheckableContentHash(upload.contentHash)) {
    response.sendError(400, 'Prism Host can’t check hashes of this kind. Update Prism Host.');
    return;
  }
  if (!(await runtime.checkOnline())) {
    response.sendError(503, 'The library’s folder can’t be reached right now.');
    return;
  }
  const { staging } = primary.uploads;
  if (request.method === 'GET') {
    response.sendJson(200, await staging.state(upload), API_VERSION_HEADERS);
    return;
  }
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const offset = readOffset(request);
  if (offset === null) {
    response.sendError(400, `An upload needs a whole-number ${PRISM_HEADERS.uploadOffset}.`);
    return;
  }
  const received = await staging.receive(upload, { body: request.stream, offset });
  switch (received.kind) {
    case 'low-on-space': {
      response.sendError(507, 'The library’s disk is too full to take this file.');
      return;
    }
    case 'too-many-bytes': {
      response.sendError(400, 'The request held more bytes than the upload’s size.');
      return;
    }
    case 'verified': {
      // An add note may be waiting for this file.
      primary.notes.applier.wake();
      response.sendJson(200, received, API_VERSION_HEADERS);
      return;
    }
    default: {
      response.sendJson(200, received, API_VERSION_HEADERS);
    }
  }
}

/** The request's upload offset, or `null` if it has none or it isn't a whole number. */
function readOffset(request: SyncServerRequest): number | null {
  const header = request.headers[PRISM_HEADERS.uploadOffset];
  const text = typeof header === 'string' ? header.trim() : '';
  const offset = Number(text);
  return /^\d+$/u.test(text) && Number.isSafeInteger(offset) ? offset : null;
}
