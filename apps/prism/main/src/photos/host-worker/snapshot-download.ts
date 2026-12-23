import {
  buildSnapshotDownloadHeaders,
  HOST_API_PATHS,
  HOST_API_VERSION,
  parseSnapshotResponseHeaders,
  PRISM_HEADERS,
  type SnapshotMetadata,
  SnapshotMetadataSchema,
  type SyncStreamResponse,
  type SyncTransportClient,
  SyncTransportError,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};
const HTTP_OK = 200;
const HTTP_PARTIAL_CONTENT = 206;
const HTTP_PRECONDITION_FAILED = 412;
const HTTP_RANGE_NOT_SATISFIABLE = 416;
const MAX_SNAPSHOT_ATTEMPTS = 2;

interface PartialSnapshotRecord {
  catalogEpoch: string;
  changeNumber: number;
  compressedBytes: number;
  sha256: string;
}

/** Options for downloading a compressed zstd catalog snapshot beside `catalogFile`. */
export interface DownloadSnapshotOptions {
  /** Path to the target standalone per-host catalog file; partial downloads live beside it. */
  catalogFile: string;
  /** Active HTTP/2 transport client connected to Prism Host. */
  client: SyncTransportClient;
  /** Aborts the download cleanly when the worker stops or disconnects. */
  signal?: AbortSignal;
  /** Optional timeout for metadata and stream handshake requests. */
  timeoutMs?: number;
}

/** Verified compressed snapshot ready on disk to hand to `restoreSnapshot`. */
export interface DownloadedSnapshot {
  /** Metadata reported by the host and verified against the downloaded bytes. */
  metadata: SnapshotMetadata;
  /** Path to the verified `.zst` file beside `catalogFile`. */
  snapshotFile: string;
  /** Removes the temporary downloaded snapshot and its resume sidecar after restore. */
  cleanup: () => Promise<void>;
}

function partialSnapshotPaths(catalogFile: string): { partFile: string; stateFile: string } {
  const dir = path.dirname(catalogFile);
  const base = path.basename(catalogFile);
  return {
    partFile: path.join(dir, `.${base}.snapshot.part.zst`),
    stateFile: path.join(dir, `.${base}.snapshot.part.json`),
  };
}

async function readPartialRecord(stateFile: string): Promise<PartialSnapshotRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(stateFile, 'utf8')) as Partial<PartialSnapshotRecord>;
    if (
      typeof parsed.catalogEpoch === 'string' &&
      typeof parsed.sha256 === 'string' &&
      typeof parsed.compressedBytes === 'number' &&
      typeof parsed.changeNumber === 'number'
    ) {
      return parsed as PartialSnapshotRecord;
    }
    return null;
  } catch {
    return null;
  }
}

async function fileSizeOrZero(filePath: string): Promise<number> {
  return (await stat(filePath).catch(() => null))?.size ?? 0;
}

async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

async function removePartialFiles(partFile: string, stateFile: string): Promise<void> {
  await Promise.all([rm(partFile, { force: true }), rm(stateFile, { force: true })]);
}

/** What the host's snapshot holds. The host builds one first if it has none. */
export async function fetchSnapshotMeta(
  client: SyncTransportClient,
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): Promise<SnapshotMetadata> {
  const { body } = await client.requestJson({
    headers: API_VERSION_HEADERS,
    method: 'GET',
    path: HOST_API_PATHS.snapshotMeta,
    schema: SnapshotMetadataSchema,
    signal,
    timeoutMs,
  });
  return body;
}

async function determineResumeOffset(
  partFile: string,
  stateFile: string,
  meta: SnapshotMetadata,
): Promise<number> {
  const saved = await readPartialRecord(stateFile);
  if (!saved || saved.catalogEpoch !== meta.catalogEpoch || saved.sha256 !== meta.sha256) {
    await removePartialFiles(partFile, stateFile);
    return 0;
  }
  const existingSize = await fileSizeOrZero(partFile);
  if (existingSize === 0 || existingSize > meta.compressedBytes) {
    await removePartialFiles(partFile, stateFile);
    return 0;
  }
  return existingSize;
}

async function writePartialRecord(stateFile: string, meta: SnapshotMetadata): Promise<void> {
  const record: PartialSnapshotRecord = {
    catalogEpoch: meta.catalogEpoch,
    changeNumber: meta.changeNumber,
    compressedBytes: meta.compressedBytes,
    sha256: meta.sha256,
  };
  await writeFile(stateFile, `${JSON.stringify(record)}\n`, 'utf8');
}

function buildRequestHeaders(meta: SnapshotMetadata, offset: number): Record<string, string> {
  return {
    ...API_VERSION_HEADERS,
    ...buildSnapshotDownloadHeaders(
      offset > 0
        ? {
            expectedEpoch: meta.catalogEpoch,
            expectedSha256: meta.sha256,
            range: { start: offset },
          }
        : { expectedEpoch: meta.catalogEpoch },
    ),
  };
}

function isSnapshotChangedStatus(status: number): boolean {
  return status === HTTP_PRECONDITION_FAILED || status === HTTP_RANGE_NOT_SATISFIABLE;
}

function canAppendPartial(
  response: SyncStreamResponse,
  meta: SnapshotMetadata,
  offset: number,
): boolean {
  if (response.status !== HTTP_PARTIAL_CONTENT || offset <= 0) {
    return false;
  }
  const parsed = parseSnapshotResponseHeaders(response.headers);
  return (
    parsed?.contentRange?.start === offset &&
    parsed.sha256 === meta.sha256 &&
    parsed.catalogEpoch === meta.catalogEpoch
  );
}

async function writeAndVerifySnapshotStream(params: {
  meta: SnapshotMetadata;
  offset: number;
  partFile: string;
  response: SyncStreamResponse;
  stateFile: string;
}): Promise<DownloadedSnapshot> {
  const { meta, offset, partFile, response, stateFile } = params;
  const parsedHeaders = parseSnapshotResponseHeaders(response.headers);
  const isResuming = canAppendPartial(response, meta, offset);
  const writeStream = createWriteStream(partFile, { flags: isResuming ? 'a' : 'w' });
  try {
    await pipeline(response.body, writeStream);
  } finally {
    response.close();
  }

  const expectedSha = parsedHeaders?.sha256 ?? meta.sha256;
  const actualSha = await hashFileSha256(partFile);
  if (actualSha !== expectedSha) {
    await removePartialFiles(partFile, stateFile);
    throw new SyncTransportError(
      'protocol-error',
      'Downloaded catalog snapshot failed SHA-256 verification.',
    );
  }

  return {
    cleanup: () => removePartialFiles(partFile, stateFile),
    metadata: {
      ...meta,
      catalogEpoch: parsedHeaders?.catalogEpoch ?? meta.catalogEpoch,
      changeNumber: parsedHeaders?.changeNumber ?? meta.changeNumber,
      sha256: expectedSha,
    },
    snapshotFile: partFile,
  };
}

async function attemptSnapshotDownload(params: {
  canRetry: boolean;
  client: SyncTransportClient;
  partFile: string;
  signal: AbortSignal | undefined;
  stateFile: string;
  timeoutMs: number | undefined;
}): Promise<DownloadedSnapshot | null> {
  const { canRetry, client, partFile, signal, stateFile, timeoutMs } = params;
  const meta = await fetchSnapshotMeta(client, signal, timeoutMs);
  let offset = await determineResumeOffset(partFile, stateFile, meta);

  if (offset > 0 && offset === meta.compressedBytes) {
    if ((await hashFileSha256(partFile)) === meta.sha256) {
      return {
        cleanup: () => removePartialFiles(partFile, stateFile),
        metadata: meta,
        snapshotFile: partFile,
      };
    }
    await removePartialFiles(partFile, stateFile);
    offset = 0;
  }

  await writePartialRecord(stateFile, meta);
  const response = await client.openStream({
    headers: buildRequestHeaders(meta, offset),
    method: 'GET',
    path: HOST_API_PATHS.snapshotDownload,
    signal,
    timeoutMs,
  });

  if (isSnapshotChangedStatus(response.status) && canRetry) {
    response.close();
    await removePartialFiles(partFile, stateFile);
    return null;
  }
  if (response.status !== HTTP_OK && response.status !== HTTP_PARTIAL_CONTENT) {
    response.close();
    const code = response.status === 401 || response.status === 403 ? 'unauthorized' : 'http-error';
    throw new SyncTransportError(code, `Snapshot download failed with HTTP ${response.status}.`, {
      status: response.status,
    });
  }

  return await writeAndVerifySnapshotStream({ meta, offset, partFile, response, stateFile });
}

/**
 * Downloads the host's compressed zstd catalog snapshot to a temporary file beside `catalogFile`,
 * resuming from an existing partial file with HTTP `Range` + `If-Match` headers when the host's
 * snapshot epoch and SHA-256 still match. Never buffers the snapshot in memory.
 */
export async function downloadSnapshot(
  options: DownloadSnapshotOptions,
): Promise<DownloadedSnapshot> {
  const { catalogFile, client, signal, timeoutMs } = options;
  await mkdir(path.dirname(catalogFile), { recursive: true });
  const { partFile, stateFile } = partialSnapshotPaths(catalogFile);

  for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const result = await attemptSnapshotDownload({
      canRetry: attempt + 1 < MAX_SNAPSHOT_ATTEMPTS,
      client,
      partFile,
      signal,
      stateFile,
      timeoutMs,
    });
    if (result) {
      return result;
    }
  }

  throw new SyncTransportError('http-error', 'Snapshot changed on host during download.');
}
