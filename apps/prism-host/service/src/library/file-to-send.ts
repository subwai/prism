import type { PhotoLibrary } from '@prism/library';
import { isSameModifiedTime, type SyncServerResponse } from '@prism/sync';
import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';

// What every route that sends a file from the library checks first. Each function answers the
// request itself when the file can't be sent, so the route only has to stop.

/** Answers that the library's disk is offline. */
export function answerLibraryOffline(library: PhotoLibrary, response: SyncServerResponse): void {
  response.sendError(503, library.share.offlineReason ?? 'The library volume is offline.');
}

/** The library's file with this ID and its size and times, or `null` after answering why not. */
export async function findFileToSend(
  library: PhotoLibrary,
  id: string,
  response: SyncServerResponse,
): Promise<{ path: string; stats: Stats } | null> {
  // Checked before reading the disk, so an unmounted drive or a swapped folder isn't mistaken for
  // a missing file.
  if ((await library.share.check()) !== 'online') {
    answerLibraryOffline(library, response);
    return null;
  }
  try {
    const path = await library.resolve(id);
    const stats = await stat(path);
    if (!stats.isFile()) {
      response.sendError(404, 'This is not a file.');
      return null;
    }
    return { path, stats };
  } catch (error) {
    if (await library.share.failedOffline(error)) {
      answerLibraryOffline(library, response);
    } else {
      response.sendError(404, 'File not found.');
    }
    return null;
  }
}

/**
 * Whether the file still has the size and modified time the request asks for, where it names
 * them. Answers `412` if it doesn't.
 */
export function isVersionAskedFor(
  asked: { modifiedTimeMs: number | null; sizeBytes: number | null },
  stats: Stats,
  response: SyncServerResponse,
): boolean {
  if (asked.sizeBytes !== null && asked.sizeBytes !== stats.size) {
    response.sendError(412, 'File size changed on the host.');
    return false;
  }
  if (asked.modifiedTimeMs !== null && !isSameModifiedTime(asked.modifiedTimeMs, stats.mtimeMs)) {
    response.sendError(412, 'File modified time changed on the host.');
    return false;
  }
  return true;
}
