import type { OriginalPlace } from '#photos/host-config';
import { type OriginalMode, wantsUnedited } from '#photos/main/media-protocol/local-media-response';
import { isPreviewFormat, parsePositiveInteger } from '@prism/shared';
import {
  buildOriginalPath,
  buildPreviewPath,
  clampPreviewDimension,
  DEFAULT_PREVIEW_DIMENSION_PX,
  PRISM_HEADERS,
  readSingleHeader,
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

/** Function that opens a multiplexed HTTP/2 stream to `hostId`. */
export type HostMediaStreamOpener = (
  hostId: string,
  options: StreamRequestOptions,
) => Promise<SyncStreamResponse>;

/** Parameters for streaming a remote original or screen-sized preview from a Prism Host. */
export interface HostMediaResponseOptions {
  headers: Headers;
  mode: OriginalMode;
  openStream: HostMediaStreamOpener;
  place: OriginalPlace;
  request: Request;
  url: URL;
}

/** The size of the preview to ask the host for, for the size the window's URL asks for. */
function previewDimension(raw: string | null): number {
  const dimensionPx = parsePositiveInteger(raw ?? '');
  return dimensionPx === null ? DEFAULT_PREVIEW_DIMENSION_PX : clampPreviewDimension(dimensionPx);
}

/**
 * Builds the versioned Host API path for an original or screen-sized preview request. The original
 * of a photo the window can't show from its file is asked for as a preview of its full size, which
 * the host converts.
 */
function buildHostMediaPath(place: OriginalPlace, mode: OriginalMode, url: URL): string {
  const previewFlag = url.searchParams.get('preview');
  const unedited = wantsUnedited(url);
  const wantsPreview = mode === 'preview' || previewFlag === '1' || previewFlag === 'true';
  if (!wantsPreview) {
    return place.needsConversion
      ? buildPreviewPath(place.entry, { full: true, unedited })
      : buildOriginalPath(place.entry);
  }
  const maxDimensionPx = previewDimension(
    url.searchParams.get('maxDimensionPx') ?? url.searchParams.get('max'),
  );
  const format = url.searchParams.get('format') ?? '';
  const thumbnailKey = url.searchParams.get('thumbnailKey') ?? undefined;
  return buildPreviewPath(place.entry, {
    format: isPreviewFormat(format) ? format : undefined,
    maxDimensionPx,
    thumbnailKey: thumbnailKey && thumbnailKey.length > 0 ? thumbnailKey : undefined,
    unedited,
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
    const value = readSingleHeader(upstreamHeaders, name);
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
  const hostPath = buildHostMediaPath(options.place, options.mode, options.url);
  const method = options.request.method === 'HEAD' ? 'HEAD' : 'GET';
  const upstreamHeaders = buildUpstreamRequestHeaders(options.request, options.url);

  let upstream: SyncStreamResponse;
  try {
    upstream = await options.openStream(options.place.hostId, {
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
