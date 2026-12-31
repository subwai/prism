import { RequestQueue } from '#data/media/request-queue';
import { isQueryAbout } from '#data/session/queries';
import type { FileInfoResult, PhotoEntry, PhotosAPI } from '@prism/shared';
import { type QueryClient, queryOptions } from '@tanstack/react-query';

function fileInfoKey(entryId: string) {
  return ['fileInfo', entryId] as const;
}

/**
 * What the session has read of the info in photos' and videos' files, for the Info panel. The
 * worker reads one file at a time for it, and a read for a photo browsed past before its turn is
 * dropped, so holding an arrow key with the panel open reads only the photo it stops on. A file
 * is read again once it changes, and once the share comes back if it was offline.
 */
export class FileInfoReads {
  private readonly reads = new RequestQueue(1);
  /** Whether the share was offline at the worker's last report. */
  private wasShareOffline = false;
  private readonly stopListening: (() => void)[];

  constructor(
    private readonly api: PhotosAPI,
    private readonly queries: QueryClient,
  ) {
    this.stopListening = [
      api.onStale((entryIds) => this.forgetContents(entryIds)),
      api.onActivity(({ offline }) => this.followShareOffline(offline)),
    ];
  }

  /**
   * Every field the file of `entryId` holds, or why it could not be read. TanStack Query aborts
   * the read once nothing shows it, which drops it if it has not started.
   */
  query(entryId: string) {
    return queryOptions({
      queryFn: ({ signal }) =>
        this.reads.run(entryId, () => this.api.readFileInfo(entryId), signal),
      queryKey: fileInfoKey(entryId),
    });
  }

  /**
   * The edits made to `entry` in Lightroom, from the catalog, or `null` without any. Their hash is
   * in the key, so they are read again as they change. They are also read again each time the panel
   * comes to the photo, which takes a millisecond or two, as a change to only what Prism can't show
   * leaves the hash as it was.
   */
  adjustmentsQuery(entry: PhotoEntry) {
    return queryOptions({
      queryFn: () => this.api.readAdjustments(entry.id),
      queryKey: ['adjustments', entry.id, entry.adjustmentsHash ?? null] as const,
      staleTime: 0,
    });
  }

  /**
   * Once the share is back online, reads again the files that could not be read while it was
   * gone: the one the panel shows at once, the rest when next shown.
   */
  private followShareOffline(isOffline: boolean) {
    if (this.wasShareOffline && !isOffline) {
      this.queries
        .invalidateQueries({
          predicate: ({ state }) => (state.data as FileInfoResult | undefined)?.kind === 'failed',
          queryKey: ['fileInfo'],
        })
        .catch(() => null);
    }
    this.wasShareOffline = isOffline;
  }

  /** Forgets what was read of entries whose files changed, so they are read again. */
  private forgetContents(entryIds: string[]) {
    const ids = new Set(entryIds);
    this.queries
      .invalidateQueries({ predicate: ({ queryKey }) => isQueryAbout(queryKey, ['fileInfo'], ids) })
      .catch(() => null);
  }

  /** Stops following the worker, as the session ends. */
  close() {
    for (const stop of this.stopListening) {
      stop();
    }
  }
}
