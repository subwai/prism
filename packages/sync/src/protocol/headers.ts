import { HOST_API_VERSION } from '#protocol/versions';

/** Custom HTTP headers shared between Prism Host and clients for resumable binary transfers. */
export const PRISM_HEADERS = {
  apiVersion: 'x-prism-api-version',
  catalogEpoch: 'x-prism-catalog-epoch',
  changeNumber: 'x-prism-change-number',
  expectedModifiedMs: 'x-prism-expected-modified-ms',
  expectedSize: 'x-prism-expected-size',
  fileModifiedMs: 'x-prism-file-modified-ms',
  fileSize: 'x-prism-file-size',
  snapshotFormat: 'x-prism-snapshot-format',
  snapshotSha256: 'x-prism-snapshot-sha256',
  /** Where an upload request's bytes start in the file; see `protocol/uploads.ts`. */
  uploadOffset: 'x-prism-upload-offset',
} as const;

/** The header that names the Host API version, which every request and response carries. */
export const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

export type SyncHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

/** An inclusive byte range (`bytes=start-` or `bytes=start-end`). */
export interface ByteRange {
  /** Inclusive ending byte offset, or omitted to read through the end of the file. */
  end?: number;
  /** Inclusive starting byte offset. */
  start: number;
}

/** A resolved HTTP `Content-Range: bytes start-end/total` header value. */
export interface ContentRange {
  end: number;
  start: number;
  total: number;
}

export type ClampedByteRange =
  | { end: number; kind: 'ok'; start: number }
  | { kind: 'unsatisfiable' };

export interface SnapshotDownloadHeaderOptions {
  /** Require the host's snapshot to still match this catalog epoch before resuming. */
  expectedEpoch?: string;
  /** Require the host's snapshot to still match this SHA-256 hash (`If-Match`) before resuming. */
  expectedSha256?: string;
  range?: ByteRange;
}

export interface SnapshotResponseHeaderValues {
  catalogEpoch: string;
  changeNumber: number;
  contentRange: ContentRange | null;
  formatVersion: number;
  sha256: string;
}

export interface OriginalRangeHeaderOptions {
  /** Expected file modified time (ms) so a resumed range never mixes two file versions. */
  expectedModifiedMs?: number;
  /** Expected file byte size so a resumed range never mixes two file versions. */
  expectedSize?: number;
  range?: ByteRange;
}

export interface OriginalRangeHeaderValues {
  expectedModifiedMs: number | null;
  expectedSize: number | null;
  range: ByteRange | null;
}

const BYTE_RANGE_PATTERN = /^bytes=(?<start>\d+)-(?<end>\d*)$/u;
const CONTENT_RANGE_PATTERN = /^bytes (?<start>\d+)-(?<end>\d+)\/(?<total>\d+)$/u;

function parseSafeNonNegativeInt(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseFiniteNumber(raw: string): number | null {
  if (raw.trim().length === 0) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** The value of the header `name`, without spaces around it, or its first if it was sent twice. */
export function readSingleHeader(headers: SyncHeaders, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return null;
}

/** Whether an `If-None-Match` header says the client already has the version named `etag`. */
export function matchesIfNoneMatch(headers: SyncHeaders, etag: string): boolean {
  const header = readSingleHeader(headers, 'if-none-match');
  return (
    header !== null &&
    (header === '*' || header.split(',').some((candidate) => candidate.trim() === etag))
  );
}

/** Parses a single HTTP `Range` header (`bytes=start-` or `bytes=start-end`). */
export function parseByteRangeHeader(header: string): ByteRange | null {
  const match = BYTE_RANGE_PATTERN.exec(header.trim());
  if (!match) {
    return null;
  }
  const { end: endText, start: startText } = match.groups ?? {};
  if (startText === undefined || endText === undefined) {
    return null;
  }
  const start = parseSafeNonNegativeInt(startText);
  if (start === null) {
    return null;
  }
  if (endText === '') {
    return { start };
  }
  const end = parseSafeNonNegativeInt(endText);
  if (end === null || end < start) {
    return null;
  }
  return { end, start };
}

/** Formats a `ByteRange` into an HTTP `Range` header value. */
export function formatByteRangeHeader(range: ByteRange): string {
  if (!Number.isSafeInteger(range.start) || range.start < 0) {
    throw new RangeError('ByteRange start must be a non-negative safe integer.');
  }
  if (range.end === undefined) {
    return `bytes=${range.start}-`;
  }
  if (!Number.isSafeInteger(range.end) || range.end < range.start) {
    throw new RangeError('ByteRange end must be a safe integer >= start.');
  }
  return `bytes=${range.start}-${range.end}`;
}

/** Clamps a requested byte range against a known file size, or reports `unsatisfiable`. */
export function clampByteRange(range: ByteRange, totalBytes: number): ClampedByteRange {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || range.start >= totalBytes) {
    return { kind: 'unsatisfiable' };
  }
  const end = range.end === undefined ? totalBytes - 1 : Math.min(range.end, totalBytes - 1);
  if (end < range.start) {
    return { kind: 'unsatisfiable' };
  }
  return { end, kind: 'ok', start: range.start };
}

/** Formats a `Content-Range: bytes start-end/total` header value. */
export function formatContentRangeHeader(range: ContentRange): string {
  return `bytes ${range.start}-${range.end}/${range.total}`;
}

/** Parses an HTTP `Content-Range: bytes start-end/total` header value. */
export function parseContentRangeHeader(header: string): ContentRange | null {
  const match = CONTENT_RANGE_PATTERN.exec(header.trim());
  if (!match) {
    return null;
  }
  const { end: endText, start: startText, total: totalText } = match.groups ?? {};
  if (startText === undefined || endText === undefined || totalText === undefined) {
    return null;
  }
  const start = parseSafeNonNegativeInt(startText);
  const end = parseSafeNonNegativeInt(endText);
  const total = parseSafeNonNegativeInt(totalText);
  if (start === null || end === null || total === null || end < start || end >= total) {
    return null;
  }
  return { end, start, total };
}

/** Builds request headers for starting or resuming a catalog snapshot download. */
export function buildSnapshotDownloadHeaders(
  options: SnapshotDownloadHeaderOptions = {},
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (options.range) {
    headers.range = formatByteRangeHeader(options.range);
  }
  if (options.expectedEpoch !== undefined) {
    headers[PRISM_HEADERS.catalogEpoch] = options.expectedEpoch;
  }
  if (options.expectedSha256 !== undefined) {
    headers['if-match'] = `"${options.expectedSha256}"`;
  }
  return headers;
}

/** Parses snapshot metadata headers returned by the host on a snapshot download response. */
export function parseSnapshotResponseHeaders(
  headers: SyncHeaders,
): SnapshotResponseHeaderValues | null {
  const catalogEpoch = readSingleHeader(headers, PRISM_HEADERS.catalogEpoch);
  const changeNumberRaw = readSingleHeader(headers, PRISM_HEADERS.changeNumber);
  const formatVersionRaw = readSingleHeader(headers, PRISM_HEADERS.snapshotFormat);
  const sha256 = readSingleHeader(headers, PRISM_HEADERS.snapshotSha256);

  if (!catalogEpoch || !changeNumberRaw || !formatVersionRaw || !sha256) {
    return null;
  }
  const changeNumber = parseSafeNonNegativeInt(changeNumberRaw);
  const formatVersion = parseSafeNonNegativeInt(formatVersionRaw);
  if (changeNumber === null || formatVersion === null || formatVersion < 1) {
    return null;
  }

  const contentRangeRaw = readSingleHeader(headers, 'content-range');
  const contentRange = contentRangeRaw === null ? null : parseContentRangeHeader(contentRangeRaw);
  if (contentRangeRaw !== null && contentRange === null) {
    return null;
  }

  return {
    catalogEpoch,
    changeNumber,
    contentRange,
    formatVersion,
    sha256,
  };
}

/** Builds request headers for a resumable range download of an original photo or video. */
export function buildOriginalRangeHeaders(
  options: OriginalRangeHeaderOptions = {},
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (options.range) {
    headers.range = formatByteRangeHeader(options.range);
  }
  if (options.expectedSize !== undefined) {
    headers[PRISM_HEADERS.expectedSize] = String(options.expectedSize);
  }
  if (options.expectedModifiedMs !== undefined) {
    headers[PRISM_HEADERS.expectedModifiedMs] = String(options.expectedModifiedMs);
  }
  return headers;
}

/** Parses range and expected-file-identity headers from an incoming original-file request. */
export function parseOriginalRangeHeaders(headers: SyncHeaders): OriginalRangeHeaderValues | null {
  const rangeRaw = readSingleHeader(headers, 'range');
  const range = rangeRaw === null ? null : parseByteRangeHeader(rangeRaw);
  if (rangeRaw !== null && range === null) {
    return null;
  }

  const sizeRaw = readSingleHeader(headers, PRISM_HEADERS.expectedSize);
  const expectedSize = sizeRaw === null ? null : parseSafeNonNegativeInt(sizeRaw);
  if (sizeRaw !== null && expectedSize === null) {
    return null;
  }

  const modifiedRaw = readSingleHeader(headers, PRISM_HEADERS.expectedModifiedMs);
  const expectedModifiedMs = modifiedRaw === null ? null : parseFiniteNumber(modifiedRaw);
  if (modifiedRaw !== null && expectedModifiedMs === null) {
    return null;
  }

  return {
    expectedModifiedMs,
    expectedSize,
    range,
  };
}
