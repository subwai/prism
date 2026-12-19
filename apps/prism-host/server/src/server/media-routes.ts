import type { HostLibraryRuntime } from '#library/host-library';
import { streamOriginalEntry } from '#library/original-streamer';
import { parsePreviewQueryParams, previewCacheKeyFor } from '#library/preview-cache';
import { createThumbnailStream } from '#library/thumbnail-streamer';
import type { HostRouteContext } from '#server/routes';
import { mediaKind } from '@prism/media';
import {
  HOST_API_PATHS,
  HOST_API_VERSION,
  PRISM_HEADERS,
  type SyncHeaders,
  type SyncServerRequest,
  type SyncServerResponse,
  ThumbnailStreamRequestSchema,
} from '@prism/sync';
import { Readable } from 'node:stream';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/u;

function readSingleHeader(headers: SyncHeaders, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return null;
}

function parseEntryNumberSuffix(pathname: string, prefix: string): number | null {
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const raw = pathname.slice(prefix.length);
  if (!POSITIVE_INT_PATTERN.test(raw)) {
    return -1;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : -1;
}

function noteLiveDiskActivity(runtime: HostLibraryRuntime): void {
  runtime.primary?.mirrorRateLimiter.noteDiskActivity();
}

function requireLibraryRuntime(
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

/** Handles `POST /api/v1/thumbnails/stream` with screen-order binary framing and cancellation. */
export async function handleThumbnailStreamRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return;
  }

  const body = await request.readJson(ThumbnailStreamRequestSchema);
  noteLiveDiskActivity(runtime);
  const entriesByNumber = runtime.findEntriesByNumbers(body.items.map((item) => item.entry));
  const stream = createThumbnailStream({
    entriesByNumber,
    ffmpeg: context.ffmpeg,
    items: body.items,
    library: runtime.library,
    maxInFlightBytes: body.maxInFlightBytes,
    onThumbnailPacked: () => {
      runtime.emitActivity();
    },
    packedStore: runtime.packedStore,
    signal: request.signal,
  });
  await response.sendStream(200, stream, {
    ...API_VERSION_HEADERS,
    'cache-control': 'no-store',
    'content-type': 'application/octet-stream',
  });
}

/** Handles `GET` / `HEAD /api/v1/previews/:entry` (`buildPreviewPath`). Returns true if matched. */
export async function handlePreviewRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const entryNumber = parseEntryNumberSuffix(request.path, HOST_API_PATHS.previewPrefix);
  if (entryNumber === null) {
    return false;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.sendError(405, 'Method not allowed.');
    return true;
  }
  if (entryNumber < 1) {
    response.sendError(400, 'Entry ID must be a positive integer.');
    return true;
  }

  const parsedParams = parsePreviewQueryParams(request.query);
  if (parsedParams.kind !== 'ok') {
    response.sendError(400, parsedParams.message);
    return true;
  }

  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return true;
  }

  const entry = runtime.findEntryByNumber(entryNumber);
  if (!entry) {
    response.sendError(404, 'Entry not found.');
    return true;
  }
  if (mediaKind(entry.id) !== 'image') {
    response.sendError(415, 'Screen-sized previews are only supported for photos.');
    return true;
  }

  const cacheKey = previewCacheKeyFor(entry, parsedParams.params);
  const expectedEtag = `"${cacheKey}"`;
  const ifNoneMatch = readSingleHeader(request.headers, 'if-none-match');
  if (
    ifNoneMatch &&
    (ifNoneMatch === '*' ||
      ifNoneMatch.split(',').some((candidate) => candidate.trim() === expectedEtag))
  ) {
    await response.sendStream(304, Readable.from([]), {
      ...API_VERSION_HEADERS,
      'cache-control': 'private, max-age=31536000, immutable',
      etag: expectedEtag,
    });
    return true;
  }

  let preview = runtime.previewCache.get(cacheKey);
  if (!preview) {
    if (!(await runtime.checkOnline())) {
      response.sendError(
        503,
        runtime.library.share.offlineReason ?? 'The library volume is offline.',
      );
      return true;
    }
    try {
      noteLiveDiskActivity(runtime);
      preview = await runtime.previewCache.getOrGenerate({
        entry,
        library: runtime.library,
        params: parsedParams.params,
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted) {
        return true;
      }
      if (await runtime.library.share.failedOffline(error)) {
        response.sendError(
          503,
          runtime.library.share.offlineReason ?? 'The library volume is offline.',
        );
        return true;
      }
      response.sendError(404, 'Could not generate preview for this entry.');
      return true;
    }
  }

  const headers: Record<string, string> = {
    ...API_VERSION_HEADERS,
    'cache-control': 'private, max-age=31536000, immutable',
    'content-length': String(preview.data.byteLength),
    'content-type': preview.type,
    etag: preview.etag,
  };
  await response.sendStream(
    200,
    request.method === 'HEAD' ? Readable.from([]) : Readable.from([preview.data]),
    headers,
  );
  return true;
}

/** Handles `GET` / `HEAD /api/v1/originals/:entry` (`buildOriginalPath`). Returns true if matched. */
export async function handleOriginalRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const entryNumber = parseEntryNumberSuffix(request.path, HOST_API_PATHS.originalPrefix);
  if (entryNumber === null) {
    return false;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.sendError(405, 'Method not allowed.');
    return true;
  }
  if (entryNumber < 1) {
    response.sendError(400, 'Entry ID must be a positive integer.');
    return true;
  }

  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return true;
  }

  const entry = runtime.findEntryByNumber(entryNumber);
  if (!entry || entry.kind === 0) {
    response.sendError(404, 'Original entry not found.');
    return true;
  }

  noteLiveDiskActivity(runtime);
  await streamOriginalEntry({
    entry,
    library: runtime.library,
    request,
    response,
  });
  return true;
}
