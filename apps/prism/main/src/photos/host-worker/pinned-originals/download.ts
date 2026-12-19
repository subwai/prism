import type { WantedFile } from '#photos/host-worker/pinned-originals/folder-plan';
import { API_VERSION_HEADERS } from '#photos/host-worker/sync-connection';
import {
  buildOriginalPath,
  PRISM_HEADERS,
  type SyncTransportClient,
  SyncTransportError,
} from '@prism/sync';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm, stat, utimes } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const OK = 200;
/** The host answers with this when the file no longer has the size and time it was asked for. */
const PRECONDITION_FAILED = 412;
const SERVER_ERRORS_FROM = 500;

/**
 * How a download ended. `skipped` means the host had no such file as the catalog lists, as when
 * it changed after the catalog last caught up; the next pass tries it again from the new listing.
 */
export type DownloadEnd = { kind: 'downloaded' } | { kind: 'skipped'; status: number };

export interface DownloadOptions {
  client: SyncTransportClient;
  file: WantedFile;
  /** Where the copy goes. */
  destination: string;
  signal: AbortSignal;
  timeoutMs: number;
}

/**
 * Downloads the original `file` from the host to `destination`: into a file beside it first,
 * given the original's modified time and then renamed over it, so a copy that is there is always
 * whole. The host sends it only if it still has the size and time the catalog lists. Throws if
 * the host can't be reached or can't read its library, so the caller can wait for it.
 */
export async function downloadOriginal(options: DownloadOptions): Promise<DownloadEnd> {
  const { client, destination, file, signal, timeoutMs } = options;
  const response = await client.openStream({
    headers: {
      ...API_VERSION_HEADERS,
      [PRISM_HEADERS.expectedModifiedMs]: String(file.modifiedMs),
      [PRISM_HEADERS.expectedSize]: String(file.size),
    },
    method: 'GET',
    path: buildOriginalPath(file.entry),
    signal,
    timeoutMs,
  });
  if (response.status !== OK) {
    response.close();
    if (response.status >= SERVER_ERRORS_FROM) {
      throw new SyncTransportError('http-error', `The host answered ${response.status}.`, {
        status: response.status,
      });
    }
    return { kind: 'skipped', status: response.status };
  }

  const partial = `${destination}.${randomUUID()}.partial`;
  try {
    await pipeline(response.body, createWriteStream(partial, { flags: 'wx' }), { signal });
    const written = await stat(partial);
    if (written.size !== file.size) {
      return { kind: 'skipped', status: PRECONDITION_FAILED };
    }
    // In seconds, as a number, which keeps the fraction of a millisecond a `Date` would drop.
    const modified = file.modifiedMs / 1000;
    await utimes(partial, modified, modified);
    await rename(partial, destination);
    return { kind: 'downloaded' };
  } finally {
    response.close();
    await rm(partial, { force: true });
  }
}
