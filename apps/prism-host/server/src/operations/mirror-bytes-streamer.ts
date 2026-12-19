import type { ByteRateLimiter } from '#operations/byte-rate-limiter';
import type { PhotoLibrary } from '@prism/library';
import {
  type ByteSlice,
  type FileBytesRequest,
  HOST_API_VERSION,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';
import type { Stats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

/**
 * Each scheduler turn reads at most 8 MiB before yielding back to the scheduler, so a live
 * client's thumbnail or viewer read never waits behind a multi-gigabyte video pull.
 */
const MIRROR_CHUNK_BYTES = 8 * 1024 * 1024;

/** Buffer size per disk read inside a chunk, keeping memory bounded regardless of file size. */
const READ_SLICE_BYTES = 256 * 1024;

/** Tolerance for filesystem / JSON float timestamp precision differences (ms). */
const MODIFIED_MS_TOLERANCE = 2;

let nextJobId = 0;

/**
 * Streams the requested byte slices of `body.path` in order, with nothing between them, through
 * the library's scheduler in 8 MiB background chunks, throttled by `rateLimiter` whenever live
 * reads happened recently.
 */
export async function streamMirrorFileBytes(options: {
  body: FileBytesRequest;
  library: PhotoLibrary;
  rateLimiter: ByteRateLimiter;
  request: SyncServerRequest;
  response: SyncServerResponse;
}): Promise<void> {
  const { body, library, rateLimiter, request, response } = options;

  if ((await library.share.check()) !== 'online') {
    response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');
    return;
  }

  let filePath: string;
  let fileStat: Stats;
  try {
    filePath = await library.resolve(body.path);
    fileStat = await stat(filePath);
  } catch (error) {
    if (await library.share.failedOffline(error)) {
      response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');
      return;
    }
    response.sendError(404, 'File not found.');
    return;
  }

  if (!fileStat.isFile()) {
    response.sendError(404, 'Path is not a file.');
    return;
  }

  if (!matchesPreconditions(body, fileStat, response)) {
    return;
  }

  const totalBytes = measureRequestedBytes(body.ranges, fileStat.size);
  if (totalBytes === null) {
    response.sendError(416, 'Requested byte range extends past the end of the file.');
    return;
  }

  const chunks = splitIntoSchedulerChunks(body.ranges, MIRROR_CHUNK_BYTES);
  const stream = Readable.from(
    readChunksScheduled({
      chunks,
      expected: { mtimeMs: fileStat.mtimeMs, size: fileStat.size },
      filePath,
      library,
      rateLimiter,
      signal: request.signal,
    }),
  );

  await response.sendStream(200, stream, {
    [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
    [PRISM_HEADERS.fileModifiedMs]: String(fileStat.mtimeMs),
    [PRISM_HEADERS.fileSize]: String(fileStat.size),
    'cache-control': 'no-store',
    'content-length': String(totalBytes),
    'content-type': 'application/octet-stream',
  });
}

function matchesPreconditions(
  body: FileBytesRequest,
  fileStat: Stats,
  response: SyncServerResponse,
): boolean {
  if (body.expectedSizeBytes !== undefined && body.expectedSizeBytes !== fileStat.size) {
    response.sendError(412, 'File size changed on the host.');
    return false;
  }
  if (
    body.expectedModifiedTimeMs !== undefined &&
    Math.abs(body.expectedModifiedTimeMs - fileStat.mtimeMs) > MODIFIED_MS_TOLERANCE
  ) {
    response.sendError(412, 'File modified time changed on the host.');
    return false;
  }
  return true;
}

function measureRequestedBytes(ranges: readonly ByteSlice[], fileSize: number): number | null {
  let total = 0;
  for (const range of ranges) {
    if (range.offset + range.length > fileSize) {
      return null;
    }
    total += range.length;
  }
  return total;
}

/** Splits each requested slice into pieces of at most `chunkBytes` for scheduler fairness. */
function splitIntoSchedulerChunks(ranges: readonly ByteSlice[], chunkBytes: number): ByteSlice[] {
  const chunks: ByteSlice[] = [];
  for (const range of ranges) {
    let { length: remaining, offset } = range;
    while (remaining > 0) {
      const length = Math.min(chunkBytes, remaining);
      chunks.push({ length, offset });
      offset += length;
      remaining -= length;
    }
  }
  return chunks;
}

async function* readChunksScheduled(options: {
  chunks: readonly ByteSlice[];
  expected: { mtimeMs: number; size: number };
  filePath: string;
  library: PhotoLibrary;
  rateLimiter: ByteRateLimiter;
  signal: AbortSignal;
}): AsyncGenerator<Buffer> {
  const { chunks, expected, filePath, library, rateLimiter, signal } = options;
  for (const chunk of chunks) {
    signal.throwIfAborted();
    nextJobId += 1;
    const key = `mirror:${nextJobId}:${filePath}:${chunk.offset}`;
    const buffers = await library.scheduler.run(
      'hash',
      key,
      () => (signal.aborted ? null : 'background'),
      (schedulerSignal) =>
        readChunkFromDisk({
          chunk,
          expected,
          filePath,
          rateLimiter,
          signal: AbortSignal.any([signal, schedulerSignal]),
        }),
    );
    for (const buffer of buffers) {
      yield buffer;
    }
  }
}

async function readChunkFromDisk(options: {
  chunk: ByteSlice;
  expected: { mtimeMs: number; size: number };
  filePath: string;
  rateLimiter: ByteRateLimiter;
  signal: AbortSignal;
}): Promise<Buffer[]> {
  const { chunk, expected, filePath, rateLimiter, signal } = options;
  const handle = await open(filePath, 'r');
  try {
    const pieces: Buffer[] = [];
    let position = chunk.offset;
    let remaining = chunk.length;
    while (remaining > 0) {
      signal.throwIfAborted();
      const toRead = Math.min(READ_SLICE_BYTES, remaining);
      await rateLimiter.waitForBytes(toRead, signal);
      const buffer = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, position);
      if (bytesRead === 0) {
        throw new Error('File shrank while streaming bytes to mirror.');
      }
      pieces.push(bytesRead === toRead ? buffer : buffer.subarray(0, bytesRead));
      position += bytesRead;
      remaining -= bytesRead;
    }
    const after = await handle.stat();
    if (
      after.size !== expected.size ||
      Math.abs(after.mtimeMs - expected.mtimeMs) > MODIFIED_MS_TOLERANCE
    ) {
      throw new Error('File changed on disk while streaming bytes to mirror.');
    }
    return pieces;
  } finally {
    await handle.close();
  }
}
