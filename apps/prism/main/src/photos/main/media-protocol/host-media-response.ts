import type { HostSession } from '#photos/main/sessions';
import {
  buildOriginalPath,
  buildPreviewPath,
  DEFAULT_PREVIEW_DIMENSION_PX,
  MAX_PREVIEW_DIMENSION_PX,
  MIN_PREVIEW_DIMENSION_PX,
  PREVIEW_FORMATS,
  type PreviewFormat,
  PRISM_HEADERS,
  type StreamRequestOptions,
  type SyncHeaders,
  type SyncStreamResponse,
  SyncTransportError,
} from '@prism/sync';
import { Readable } from 'node:stream';

// HTTP byte-range requests (`Range` / `Content-Range`) let Chromium's video player jump to any
// timestamp in a multi-gigabyte video by asking only for the slice of bytes it needs. Streaming
// those bytes straight from the host's HTTP/2 response into a Web `ReadableStream` keeps main's
// memory small, and cancelling the upstream HTTP/2 stream stops the host from reading further
// bytes as soon as the user scrubs or leaves the photo.

const NOT_FOUND = 404;
const BAD_GATEWAY = 502;
const GATEWAY_TIMEOUT = 504;
const CLIENT_CLOSED_REQUEST = 499;

const FORWARDED_RESPONSE_HEADERS = [
  'accept-ranges',
  'cache-control',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'last-modified',
] as const;

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/u;

/** Function that opens a multiplexed HTTP/2 stream to `hostId`. */
export type HostMediaStreamOpener = (
  hostId: string,
  options: StreamRequestOptions,
) => Promise<SyncStreamResponse>;

/** Parameters for streaming a remote original or screen-sized preview from a Prism Host. */
export interface HostMediaResponseOptions {
  entryId: string;
  headers: Headers;
  mode: 'original' | 'preview';
  openStream: HostMediaStreamOpener;
  request: Request;
  session: HostSession;
  url: URL;
}

function parsePositiveInt(raw: string | null): number | null {
  if (!raw || !POSITIVE_INT_PATTERN.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function parsePreviewFormat(raw: string | null): PreviewFormat | undefined {
  if (!raw) {
    return undefined;
  }
  return (PREVIEW_FORMATS as readonly string[]).includes(raw) ? (raw as PreviewFormat) : undefined;
}

function clampPreviewDimension(raw: string | null): number {
  const parsed = parsePositiveInt(raw);
  if (parsed === null) {
    return DEFAULT_PREVIEW_DIMENSION_PX;
  }
  return Math.min(MAX_PREVIEW_DIMENSION_PX, Math.max(MIN_PREVIEW_DIMENSION_PX, parsed));
}

function readHeaderValue(headers: SyncHeaders, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return null;
}

/** Resolves a `media:` URL's entry identifier to the numeric host entry ID. */
async function resolveHostEntryNumber(
  session: HostSession,
  url: URL,
  entryId: string,
): Promise<number | null> {
  const fromQuery = parsePositiveInt(url.searchParams.get('entry'));
  if (fromQuery !== null) {
    return fromQuery;
  }
  const fromPath = parsePositiveInt(entryId);
  if (fromPath !== null) {
    return fromPath;
  }
  if (session.resolveEntryNumber) {
    const resolved = await session.resolveEntryNumber(entryId);
    if (resolved !== null && Number.isSafeInteger(resolved) && resolved > 0) {
      return resolved;
    }
  }
  return null;
}

/** Builds the versioned Host API path for an original or screen-sized preview request. */
function buildHostMediaPath(entryNumber: number, mode: 'original' | 'preview', url: URL): string {
  const previewFlag = url.searchParams.get('preview');
  const wantsPreview = mode === 'preview' || previewFlag === '1' || previewFlag === 'true';
  if (!wantsPreview) {
    return buildOriginalPath(entryNumber);
  }
  const maxDimensionPx = clampPreviewDimension(
    url.searchParams.get('maxDimensionPx') ?? url.searchParams.get('max'),
  );
  const format = parsePreviewFormat(url.searchParams.get('format'));
  const thumbnailKey = url.searchParams.get('thumbnailKey') ?? undefined;
  return buildPreviewPath(entryNumber, {
    format,
    maxDimensionPx,
    thumbnailKey: thumbnailKey && thumbnailKey.length > 0 ? thumbnailKey : undefined,
  });
}

function buildUpstreamRequestHeaders(request: Request, url: URL): Record<string, string> {
  const headers: Record<string, string> = {};
  const range = request.headers.get('Range');
  if (range) {
    headers.range = range;
  }
  const ifNoneMatch = request.headers.get('If-None-Match');
  if (ifNoneMatch) {
    headers['if-none-match'] = ifNoneMatch;
  }
  const ifModifiedSince = request.headers.get('If-Modified-Since');
  if (ifModifiedSince) {
    headers['if-modified-since'] = ifModifiedSince;
  }
  const expectedSize =
    request.headers.get(PRISM_HEADERS.expectedSize) ?? url.searchParams.get('expectedSize');
  if (expectedSize) {
    headers[PRISM_HEADERS.expectedSize] = expectedSize;
  }
  const expectedModifiedMs =
    request.headers.get(PRISM_HEADERS.expectedModifiedMs) ??
    url.searchParams.get('expectedModifiedMs');
  if (expectedModifiedMs) {
    headers[PRISM_HEADERS.expectedModifiedMs] = expectedModifiedMs;
  }
  return headers;
}

function copyResponseHeaders(upstreamHeaders: SyncHeaders, baseHeaders: Headers): Headers {
  const responseHeaders = new Headers(baseHeaders);
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = readHeaderValue(upstreamHeaders, name);
    if (value !== null) {
      responseHeaders.set(name, value);
    }
  }
  return responseHeaders;
}

function hasNoResponseBody(method: string, status: number): boolean {
  return method === 'HEAD' || status === 204 || status === 304;
}

/**
 * Streams an original file or screen-sized preview directly from a paired Prism Host over main's
 * reusable HTTP/2 connection, forwarding range headers and cancelling the upstream HTTP/2 stream
 * whenever Chromium aborts or cancels the response body.
 */
export async function hostMediaResponse(options: HostMediaResponseOptions): Promise<Response> {
  const entryNumber = await resolveHostEntryNumber(options.session, options.url, options.entryId);
  if (entryNumber === null) {
    return new Response('', { headers: options.headers, status: NOT_FOUND });
  }

  const hostPath = buildHostMediaPath(entryNumber, options.mode, options.url);
  const method = options.request.method === 'HEAD' ? 'HEAD' : 'GET';
  const upstreamHeaders = buildUpstreamRequestHeaders(options.request, options.url);

  let upstream: SyncStreamResponse;
  try {
    upstream = await options.openStream(options.session.hostId, {
      headers: upstreamHeaders,
      method,
      path: hostPath,
      signal: options.request.signal,
    });
  } catch (error) {
    if (error instanceof SyncTransportError) {
      if (error.code === 'aborted') {
        return new Response('', { headers: options.headers, status: CLIENT_CLOSED_REQUEST });
      }
      if (error.code === 'timeout') {
        return new Response('', { headers: options.headers, status: GATEWAY_TIMEOUT });
      }
      if (error.status !== undefined) {
        return new Response('', { headers: options.headers, status: error.status });
      }
    }
    return new Response('', { headers: options.headers, status: BAD_GATEWAY });
  }

  const responseHeaders = copyResponseHeaders(upstream.headers, options.headers);
  if (hasNoResponseBody(method, upstream.status)) {
    upstream.close();
    return new Response(null, { headers: responseHeaders, status: upstream.status });
  }

  const onAbort = (): void => {
    upstream.close();
  };
  if (options.request.signal.aborted) {
    upstream.close();
    return new Response('', { headers: options.headers, status: CLIENT_CLOSED_REQUEST });
  }
  options.request.signal.addEventListener('abort', onAbort, { once: true });
  upstream.body.once('close', () => {
    options.request.signal.removeEventListener('abort', onAbort);
  });

  // Stream bytes directly from the HTTP/2 stream to Chromium without buffering whole files.
  const webBody = Readable.toWeb(upstream.body) as ReadableStream<Uint8Array>;
  return new Response(webBody, { headers: responseHeaders, status: upstream.status });
}
