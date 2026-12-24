import type { HostLibraryRuntime } from '#library/host-library';
import { streamOriginalEntry } from '#library/original-streamer';
import {
  type CachedScreenPreview,
  type ParsedPreviewParams,
  parsePreviewQueryParams,
  previewCacheKeyFor,
} from '#library/preview-cache';
import { createThumbnailStream } from '#library/thumbnails/thumbnail-streamer';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import { requireLibraryRuntime } from '#server/routes/guards';
import type { HostRouteContext } from '#server/routes/router';
import { mediaKind } from '@prism/media';
import {
  API_VERSION_HEADERS,
  HOST_API_PATHS,
  matchesIfNoneMatch,
  type SyncServerRequest,
  type SyncServerResponse,
  ThumbnailStreamRequestSchema,
} from '@prism/sync';
import { Readable } from 'node:stream';

/** A preview's address names its version, so a device may keep it for good, a year at most. */
const PREVIEW_CACHE_CONTROL = 'private, max-age=31536000, immutable';

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/u;

/**
 * What a request under `prefix`, whose path ends in an entry's number, asks for: `otherRoute` if
 * the path isn't under it, or `answered` once it has been refused.
 */
function readEntryRequest(
  request: SyncServerRequest,
  response: SyncServerResponse,
  prefix: string,
): { kind: 'entry'; entryNumber: number } | { kind: 'otherRoute' } | { kind: 'answered' } {
  if (!request.path.startsWith(prefix)) {
    return { kind: 'otherRoute' };
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.sendError(405, 'Method not allowed.');
    return { kind: 'answered' };
  }
  const suffix = request.path.slice(prefix.length);
  const entryNumber = Number(suffix);
  if (!POSITIVE_INT_PATTERN.test(suffix) || !Number.isSafeInteger(entryNumber)) {
    response.sendError(400, 'Entry ID must be a positive integer.');
    return { kind: 'answered' };
  }
  return { entryNumber, kind: 'entry' };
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
  runtime.mirrorRateLimiter.noteDiskActivity();
  const entriesByNumber = runtime.findEntriesByNumbers(body.items.map((item) => item.entry));
  const stream = createThumbnailStream({
    entriesByNumber,
    items: body.items,
    maker: runtime.thumbnails.maker,
    maxInFlightBytes: body.maxInFlightBytes,
    packedStore: runtime.thumbnails.store,
    signal: AbortSignal.any([request.signal, runtime.library.signal]),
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
  const wanted = readEntryRequest(request, response, HOST_API_PATHS.previewPrefix);
  if (wanted.kind !== 'entry') {
    return wanted.kind === 'answered';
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

  const entry = runtime.findEntryByNumber(wanted.entryNumber);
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
  if (matchesIfNoneMatch(request.headers, expectedEtag)) {
    await response.sendStream(304, Readable.from([]), {
      ...API_VERSION_HEADERS,
      'cache-control': PREVIEW_CACHE_CONTROL,
      etag: expectedEtag,
    });
    return true;
  }

  const preview =
    runtime.previewCache.get(cacheKey) ??
    (await makePreview(runtime, { entry, params: parsedParams.params, request, response }));
  if (!preview) {
    return true;
  }

  const headers: Record<string, string> = {
    ...API_VERSION_HEADERS,
    'cache-control': PREVIEW_CACHE_CONTROL,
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

/** Makes a preview from the original, or returns `null` after answering why it can't. */
async function makePreview(
  runtime: HostLibraryRuntime,
  {
    entry,
    params,
    request,
    response,
  }: {
    entry: HostCatalogEntryRecord;
    params: ParsedPreviewParams;
    request: SyncServerRequest;
    response: SyncServerResponse;
  },
): Promise<CachedScreenPreview | null> {
  const { library } = runtime;
  const answerOffline = () =>
    response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');

  if (!(await runtime.checkOnline())) {
    answerOffline();
    return null;
  }
  try {
    runtime.mirrorRateLimiter.noteDiskActivity();
    return await runtime.previewCache.getOrGenerate({
      entry,
      library,
      params,
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal.aborted) {
      return null;
    }
    if (await library.share.failedOffline(error)) {
      answerOffline();
    } else {
      response.sendError(404, 'Could not generate preview for this entry.');
    }
    return null;
  }
}

/** Handles `GET` / `HEAD /api/v1/originals/:entry` (`buildOriginalPath`). Returns true if matched. */
export async function handleOriginalRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const wanted = readEntryRequest(request, response, HOST_API_PATHS.originalPrefix);
  if (wanted.kind !== 'entry') {
    return wanted.kind === 'answered';
  }

  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return true;
  }

  const entry = runtime.findEntryByNumber(wanted.entryNumber);
  if (!entry || entry.kind === 0) {
    response.sendError(404, 'Original entry not found.');
    return true;
  }

  runtime.mirrorRateLimiter.noteDiskActivity();
  await streamOriginalEntry({
    entry,
    library: runtime.library,
    request,
    response,
  });
  return true;
}
