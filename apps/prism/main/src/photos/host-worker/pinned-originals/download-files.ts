import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import { downloadOriginal } from '#photos/host-worker/pinned-originals/download';
import type { WantedFile } from '#photos/host-worker/pinned-originals/folder-plan';
import { makeLocalFolder } from '#photos/host-worker/pinned-originals/local-copies';
import { debug, errorMessage, type PinnedWait, runAFewAtATime } from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';
import path from 'node:path';

const log = debug('host-worker:pinned');

/**
 * How many originals download at once: enough to hide each request's round trip to a host away
 * from home, few enough to leave the host's disk to what the user opens.
 */
const DOWNLOADS_AT_ONCE = 4;
/** Downloads stop before they would leave less than this free on this Mac's disk. */
export const MINIMUM_FREE_BYTES = 10 * 1024 ** 3;
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * How downloads ended: all done, done but for files the host didn't have as listed, which the
 * next pass tries again, or stopped for a reason the window shows.
 */
export type DownloadsEnd =
  | { kind: 'done' }
  | { kind: 'skipped-some' }
  | { kind: 'stopped'; wait: PinnedWait };

export const DONE: DownloadsEnd = { kind: 'done' };
const SKIPPED_SOME: DownloadsEnd = { kind: 'skipped-some' };
const HOST_OFFLINE: DownloadsEnd = { kind: 'stopped', wait: { kind: 'host-offline' } };
const DISK_NEARLY_FULL: DownloadsEnd = {
  kind: 'stopped',
  wait: { kind: 'disk-nearly-full', minimumFreeBytes: MINIMUM_FREE_BYTES },
};

/** The one of two ends that says more: a stop over a skip, a skip over done. */
export function worseEnd(first: DownloadsEnd, second: DownloadsEnd): DownloadsEnd {
  const rank = { done: 0, 'skipped-some': 1, stopped: 2 };
  return rank[second.kind] > rank[first.kind] ? second : first;
}

/** What downloads need: where copies go, the host, the disk, and whom to tell of each. */
export interface DownloadContext {
  copiesFolder: string;
  /** The worker's connection to the host, or `null` while it is offline. */
  getClient: () => SyncTransportClient | null;
  /** How many bytes are free on the disk holding a folder. */
  freeBytes: (folder: string) => Promise<number>;
  /** Told of each file once its copy is in place. */
  onDownloaded: (file: WantedFile) => void;
  signal: AbortSignal;
}

/** Downloads `files` into `folder`, a few at a time, and says how that ended. */
export async function downloadFiles(
  context: DownloadContext,
  folder: string,
  files: readonly WantedFile[],
): Promise<DownloadsEnd> {
  await makeLocalFolder(folder);
  let end = DONE;
  const left = [...files].toReversed();
  await runAFewAtATime({
    limit: DOWNLOADS_AT_ONCE,
    run: async (file) => {
      end = worseEnd(end, await downloadOne(context, file));
    },
    takeNext: () =>
      end.kind === 'stopped' || context.signal.aborted ? null : (left.pop() ?? null),
  });
  return end;
}

/** Downloads one file, unless the host is offline or the disk nearly full, and says how. */
async function downloadOne(context: DownloadContext, file: WantedFile): Promise<DownloadsEnd> {
  const { copiesFolder, signal } = context;
  const client = context.getClient();
  if (!client) {
    return HOST_OFFLINE;
  }
  const destination = copyPathOf(copiesFolder, file.id);
  const free = await context.freeBytes(path.dirname(destination));
  if (free - file.size < MINIMUM_FREE_BYTES) {
    return DISK_NEARLY_FULL;
  }
  try {
    const downloaded = await downloadOriginal({
      client,
      destination,
      file,
      signal,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    if (downloaded.kind === 'skipped') {
      log('skipped %s: the host answered %d', file.id, downloaded.status);
      return SKIPPED_SOME;
    }
  } catch (error) {
    signal.throwIfAborted();
    log('download of %s failed: %s', file.id, errorMessage(error));
    return HOST_OFFLINE;
  }
  context.onDownloaded(file);
  return DONE;
}
