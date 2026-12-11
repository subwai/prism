import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import type { PhotoLibrary } from '@prism/library';
import { mediaType } from '@prism/media';
import {
  clampByteRange,
  formatContentRangeHeader,
  HOST_API_VERSION,
  type OriginalRangeHeaderValues,
  parseOriginalRangeHeaders,
  PRISM_HEADERS,
  type SyncHeaders,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';
import { createReadStream, type Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

/** Chunk size for streaming original photos and videos off disk without buffering whole files. */
const ORIGINAL_STREAM_HIGH_WATER_MARK = 64 * 1024;
/** Tolerance for filesystem / JSON float timestamp precision differences (ms). */
const MODIFIED_MS_TOLERANCE = 2;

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

function sendRangeNotSatisfiable(response: SyncServerResponse, totalBytes: number): void {
  response.sendJson(
    416,
    { error: 'Range not satisfiable.' },
    {
      [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
      'accept-ranges': 'bytes',
      'content-range': `bytes */${totalBytes}`,
    },
  );
}

function validateOriginalHeaders(
  request: SyncServerRequest,
  fileStat: Stats,
  response: SyncServerResponse,
): OriginalRangeHeaderValues | null {
  const parsedHeaders = parseOriginalRangeHeaders(request.headers);
  if (parsedHeaders === null) {
    if (readSingleHeader(request.headers, 'range') === null) {
      response.sendError(400, 'Invalid original file precondition header.');
    } else {
      sendRangeNotSatisfiable(response, fileStat.size);
    }
    return null;
  }
  if (parsedHeaders.expectedSize !== null && parsedHeaders.expectedSize !== fileStat.size) {
    response.sendError(412, 'Original file size changed on the host.');
    return null;
  }
  if (
    parsedHeaders.expectedModifiedMs !== null &&
    Math.abs(parsedHeaders.expectedModifiedMs - fileStat.mtimeMs) > MODIFIED_MS_TOLERANCE
  ) {
    response.sendError(412, 'Original file modified time changed on the host.');
    return null;
  }
  return parsedHeaders;
}

function matchesIfNoneMatch(headerValue: string, etag: string): boolean {
  return (
    headerValue === '*' || headerValue.split(',').some((candidate) => candidate.trim() === etag)
  );
}

/**
 * Streams an original photo or video directly from disk with HTTP byte-range (`206 Partial
 * Content`), `412` identity mismatch, `416` unsatisfiable range, `304` ETag revalidation, and
 * `503` offline-volume checks.
 */
export async function streamOriginalEntry(options: {
  entry: HostCatalogEntryRecord;
  library: PhotoLibrary;
  request: SyncServerRequest;
  response: SyncServerResponse;
}): Promise<void> {
  const { entry, library, request, response } = options;

  // Verify volume identity before reading disk so an unmounted drive or swapped folder returns 503.
  if ((await library.share.check()) !== 'online') {
    response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');
    return;
  }

  let filePath: string;
  let fileStat: Stats;
  try {
    filePath = await library.resolve(entry.id);
    fileStat = await stat(filePath);
  } catch (error) {
    if (await library.share.failedOffline(error)) {
      response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');
      return;
    }
    response.sendError(404, 'Original file not found.');
    return;
  }

  if (!fileStat.isFile()) {
    response.sendError(404, 'Original entry is not a file.');
    return;
  }

  const parsedHeaders = validateOriginalHeaders(request, fileStat, response);
  if (!parsedHeaders) {
    return;
  }

  const etag = `"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}"`;
  const baseHeaders: Record<string, string> = {
    [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
    [PRISM_HEADERS.fileModifiedMs]: String(fileStat.mtimeMs),
    [PRISM_HEADERS.fileSize]: String(fileStat.size),
    'accept-ranges': 'bytes',
    'content-type': mediaType(entry.id),
    etag,
    'last-modified': fileStat.mtime.toUTCString(),
  };

  const ifNoneMatch = readSingleHeader(request.headers, 'if-none-match');
  if (!parsedHeaders.range && ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
    await response.sendStream(304, Readable.from([]), baseHeaders);
    return;
  }

  const totalBytes = fileStat.size;
  let status = 200;
  let start = 0;
  let end = totalBytes - 1;
  const responseHeaders: Record<string, string> = { ...baseHeaders };

  if (parsedHeaders.range) {
    const clamped = clampByteRange(parsedHeaders.range, totalBytes);
    if (clamped.kind !== 'ok') {
      sendRangeNotSatisfiable(response, totalBytes);
      return;
    }
    status = 206;
    ({ end, start } = clamped);
    responseHeaders['content-range'] = formatContentRangeHeader({ end, start, total: totalBytes });
  }

  const contentLength = totalBytes === 0 ? 0 : end - start + 1;
  responseHeaders['content-length'] = String(contentLength);

  if (request.method === 'HEAD' || contentLength === 0) {
    await response.sendStream(status, Readable.from([]), responseHeaders);
    return;
  }

  const stream = createReadStream(filePath, {
    end,
    highWaterMark: ORIGINAL_STREAM_HIGH_WATER_MARK,
    start,
  });
  await response.sendStream(status, stream, responseHeaders);
}
