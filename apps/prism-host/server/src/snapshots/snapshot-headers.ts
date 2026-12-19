import {
  clampByteRange,
  type ContentRange,
  formatContentRangeHeader,
  HOST_API_VERSION,
  parseByteRangeHeader,
  PRISM_HEADERS,
  type SnapshotMetadata,
  type SyncHeaders,
} from '@prism/sync';

/** Decision produced from evaluating a client's snapshot download headers. */
export type SnapshotDownloadPlan =
  | { end: number; kind: 'full'; start: number; totalBytes: number }
  | { end: number; kind: 'partial'; start: number; totalBytes: number }
  | { kind: 'precondition-failed'; message: string }
  | { kind: 'range-not-satisfiable'; totalBytes: number };

function readHeader(headers: SyncHeaders, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return null;
}

function unquoteStrongEtag(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('W/') || trimmed.startsWith('w/')) {
    return null;
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function matchesIfMatch(headerValue: string, sha256: string): boolean {
  if (headerValue === '*') {
    return true;
  }
  return headerValue.split(',').some((candidate) => unquoteStrongEtag(candidate) === sha256);
}

/**
 * Evaluates `x-prism-catalog-epoch`, `If-Match`, `If-Range`, and `Range` headers against the
 * host's current snapshot metadata so resumed downloads never mix two snapshot versions.
 */
export function evaluateSnapshotDownloadRequest(
  headers: SyncHeaders,
  meta: SnapshotMetadata,
): SnapshotDownloadPlan {
  const expectedEpoch = readHeader(headers, PRISM_HEADERS.catalogEpoch);
  if (expectedEpoch !== null && expectedEpoch.length > 0 && expectedEpoch !== meta.catalogEpoch) {
    return {
      kind: 'precondition-failed',
      message: 'Catalog epoch changed on the host; fetch fresh snapshot metadata.',
    };
  }

  const ifMatch = readHeader(headers, 'if-match');
  if (ifMatch !== null && ifMatch.length > 0 && !matchesIfMatch(ifMatch, meta.sha256)) {
    return {
      kind: 'precondition-failed',
      message: 'Snapshot hash changed on the host; fetch fresh snapshot metadata.',
    };
  }

  const totalBytes = meta.compressedBytes;
  const rawRange = readHeader(headers, 'range');
  if (rawRange === null || rawRange.length === 0) {
    return { end: Math.max(0, totalBytes - 1), kind: 'full', start: 0, totalBytes };
  }

  // RFC 9110 §13.1.5: if `If-Range` does not match the current strong ETag, send the full file.
  const ifRange = readHeader(headers, 'if-range');
  if (ifRange !== null && ifRange.length > 0 && unquoteStrongEtag(ifRange) !== meta.sha256) {
    return { end: Math.max(0, totalBytes - 1), kind: 'full', start: 0, totalBytes };
  }

  const parsedRange = parseByteRangeHeader(rawRange);
  if (!parsedRange) {
    return { kind: 'range-not-satisfiable', totalBytes };
  }
  const clamped = clampByteRange(parsedRange, totalBytes);
  if (clamped.kind !== 'ok') {
    return { kind: 'range-not-satisfiable', totalBytes };
  }
  return { end: clamped.end, kind: 'partial', start: clamped.start, totalBytes };
}

/**
 * Builds the HTTP response headers for a `200 OK` or `206 Partial Content` snapshot stream,
 * matching `@prism/sync`'s `parseSnapshotResponseHeaders`.
 */
export function buildSnapshotResponseHeaders(options: {
  contentLength: number;
  contentRange?: ContentRange | null;
  meta: SnapshotMetadata;
}): Record<string, string> {
  const { contentLength, contentRange = null, meta } = options;
  return {
    [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
    [PRISM_HEADERS.catalogEpoch]: meta.catalogEpoch,
    [PRISM_HEADERS.changeNumber]: String(meta.changeNumber),
    [PRISM_HEADERS.snapshotFormat]: String(meta.formatVersion),
    [PRISM_HEADERS.snapshotSha256]: meta.sha256,
    'accept-ranges': 'bytes',
    'content-length': String(contentLength),
    'content-type': 'application/zstd',
    etag: `"${meta.sha256}"`,
    ...(contentRange ? { 'content-range': formatContentRangeHeader(contentRange) } : {}),
  };
}
