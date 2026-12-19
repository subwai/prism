import { HOST_API_PATHS, type SyncServerRequest, type SyncServerResponse } from '@prism/sync';
import { Readable } from 'node:stream';

/**
 * The bytes of the original numbered `entry`; `null` answers 404. With none set, every original
 * answers 503, as a host whose library is offline does.
 */
export type OriginalBytes = ((entry: number) => Buffer | null) | undefined;

/** Whether `request` asks the loopback host for an original. */
export function isOriginalRequest(request: SyncServerRequest): boolean {
  return request.path.startsWith(HOST_API_PATHS.originalPrefix);
}

/** Answers `GET /api/v1/originals/<entry>` with `originalBytes`, recording the entry asked for. */
export async function answerOriginal({
  originalBytes,
  request,
  requests,
  response,
}: {
  originalBytes: OriginalBytes;
  request: SyncServerRequest;
  requests: number[];
  response: SyncServerResponse;
}): Promise<void> {
  const entry = Number(request.path.slice(HOST_API_PATHS.originalPrefix.length));
  requests.push(entry);
  if (!originalBytes) {
    response.sendError(503, 'The library volume is offline.');
    return;
  }
  const bytes = originalBytes(entry);
  if (!bytes) {
    response.sendError(404, 'Original file not found.');
    return;
  }
  await response.sendStream(200, Readable.from([bytes]), {
    'content-length': String(bytes.byteLength),
  });
}
