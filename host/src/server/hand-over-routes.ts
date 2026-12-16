import { authorizeRequestDevice } from '#auth/devices';
import type { HostLibraryRuntime } from '#library/host-library';
import type { HostRouteContext } from '#server/routes';
import {
  type HandOverPage,
  HandOverPageSchema,
  type HandOverState,
  HOST_API_VERSION,
  MAX_HAND_OVER_PAGE_BYTES,
  PRISM_HEADERS,
  READABLE_DETAILS_FORMATS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// A hand-over gives the host what a Mac's catalog of the same library read over the share, so
// the host doesn't read every photo again; see `@prism/sync`'s `protocol/hand-over.ts`.
// `GET /api/v1/hand-over` says how far the last one got, and `POST /api/v1/hand-over/pages`
// sends the next page. Only an owner hands a catalog over. It writes nothing into the library,
// so a read-only host takes one too.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** The runtime of the library a hand-over goes to, or `null` after answering why there is none. */
function libraryForHandOver(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): HostLibraryRuntime | null {
  if (authorizeRequestDevice(context.db, request.peerFingerprint, 'owner').kind !== 'authorized') {
    response.sendError(403, 'Only an owner can hand a catalog over to this host.');
    return null;
  }
  const runtime = context.getLibraryRuntime();
  if (!runtime) {
    response.sendError(409, 'Choose the host’s library folder before handing a catalog over.');
  }
  return runtime;
}

/** How far the host's last hand-over got, and the details formats it reads. */
async function handOverState(runtime: HostLibraryRuntime): Promise<HandOverState> {
  const state = await runtime.library.catalog.call('handOverState');
  return { ...state, readableDetailsFormats: [...READABLE_DETAILS_FORMATS] };
}

/** Handles `GET /api/v1/hand-over`: how far the last hand-over got. */
export async function handleHandOverRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = libraryForHandOver(context, request, response);
  if (runtime) {
    response.sendJson(200, await handOverState(runtime), API_VERSION_HEADERS);
  }
}

/**
 * Handles `POST /api/v1/hand-over/pages`: keeps a page's thumbnails in the packed store under the
 * Mac's keys, then its details in the catalog, and wakes the media pass to adopt them.
 */
export async function handleHandOverPagesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = libraryForHandOver(context, request, response);
  if (!runtime) {
    request.stream.resume();
    return;
  }
  const page = await request.readJson(HandOverPageSchema, MAX_HAND_OVER_PAGE_BYTES);
  if (!READABLE_DETAILS_FORMATS.includes(page.detailsFormat)) {
    response.sendError(
      409,
      'This host can’t read photo details in that format. Update Prism Host.',
    );
    return;
  }
  await keepThumbnails(runtime, page);
  await runtime.library.catalog.call('keepHandOverPage', {
    detailsFormat: page.detailsFormat,
    files: page.files.map((file) => ({
      exif: file.details,
      modifiedMs: file.modifiedTimeMs,
      path: file.path,
      size: file.sizeBytes,
      thumbnailKey: file.thumbnail?.key ?? null,
    })),
    handOverId: page.handOverId,
    isLast: page.isLast,
    resumeFrom: page.resumeFrom,
  });
  runtime.mediaPass.wake();
  response.sendJson(200, await handOverState(runtime), API_VERSION_HEADERS);
}

/** Keeps the page's thumbnails under the keys the Mac kept them under, until each is adopted. */
async function keepThumbnails(runtime: HostLibraryRuntime, page: HandOverPage): Promise<void> {
  const { packedStore } = runtime;
  for (const { thumbnail } of page.files) {
    if (thumbnail && !packedStore.has(thumbnail.key)) {
      await packedStore.put(thumbnail.key, Buffer.from(thumbnail.bytes, 'base64'));
    }
  }
}
