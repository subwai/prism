import { WorkerBackend, type WorkerBackendOptions } from '#photos/worker/messages/backend';
import { LibraryViews } from '#photos/worker/views/library-views';
import type { PhotoLibrary } from '@prism/library';
import { type StillImageReader, thumbnailCache } from '@prism/media';
import type { ThumbnailResult } from '@prism/shared';

/**
 * The worker's backend for `library`, and a window that shows its entries. `show` sets what it
 * shows, and `nextThumbnailResult` resolves with the next result the worker sends for an entry's
 * thumbnail.
 */
export function openWindow(
  library: PhotoLibrary,
  cacheDirectory: string,
  stillImage?: StillImageReader,
  overrides: Pick<WorkerBackendOptions, 'conversions' | 'generateThumbnail' | 'readTile'> = {},
) {
  const listeners = new Set<(entryId: string, result: ThumbnailResult) => void>();
  const views = new LibraryViews(library);
  const backend = new WorkerBackend({
    cache: thumbnailCache(cacheDirectory),
    ...overrides,
    library,
    sendEvent: (event) => {
      if (event.kind === 'thumbnail') {
        const { entryId, ...result } = event.thumbnail;
        for (const listener of listeners) {
          listener(entryId, result as ThumbnailResult);
        }
      }
    },
    stillImage,
    views,
  });
  function nextThumbnailResult(entryId: string): Promise<ThumbnailResult> {
    return new Promise((resolve) => {
      const listener = (id: string, result: ThumbnailResult) => {
        if (id === entryId) {
          listeners.delete(listener);
          resolve(result);
        }
      };
      listeners.add(listener);
    });
  }
  function show(shown: string[]) {
    return backend.reportScreenContents({ foldersToRead: [], shown, views: [] });
  }
  /**
   * Shows only `entryId`, afresh, and resolves with the result the worker sends for its thumbnail.
   */
  async function thumbnail(entryId: string) {
    await show([]);
    const result = nextThumbnailResult(entryId);
    await show([entryId]);
    return result;
  }
  return { backend, nextThumbnailResult, show, thumbnail, views };
}
