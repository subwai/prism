import { isWholeLibrary } from '#repositories/queries/scope';
import type { CatalogViews } from '#services/views/catalog-views';
import { ViewQueue, type ViewThread } from '#services/views/view-queue';
import type { ReaderEvent } from '#threads/reader-api';

interface ReaderQueueOptions {
  emit: (event: ReaderEvent) => void;
  excludedFolders: () => readonly string[];
  libraryUnread: () => number | undefined;
  tellOrders: () => void;
  thread: ViewThread;
  views: CatalogViews;
}

/**
 * Wires a reader's `ViewQueue`. Whole-library unread counts reuse the writer's cached total only
 * when no hidden folders are locked; with locked folders, counting stays on the views' thread so
 * recursive SQLite queries never stall reader-thread window reads.
 */
export function createReaderQueue(options: ReaderQueueOptions): ViewQueue {
  const { emit, excludedFolders, libraryUnread, tellOrders, thread, views } = options;
  return new ViewQueue(
    views,
    {
      ...thread,
      unread: (spec) => {
        const unread = libraryUnread();
        return isWholeLibrary(spec) && unread !== undefined && excludedFolders().length === 0
          ? Promise.resolve(unread)
          : thread.unread(spec);
      },
    },
    (viewId, version) => {
      tellOrders();
      emit({ kind: 'view', view: { ...version, viewId } });
    },
    (busy) => emit({ activity: 'rebuildingViews', busy, kind: 'busy' }),
  );
}

/** Whether two normalized folder lists contain the exact same paths in order. */
export function sameFolderList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}
