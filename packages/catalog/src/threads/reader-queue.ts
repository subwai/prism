import type { CatalogDatabase } from '#database/catalog-database';
import { isWholeLibrary } from '#repositories/queries/scope';
import { visibleLibraryUnread } from '#services/tree/hidden-summaries';
import type { CatalogViews } from '#services/views/catalog-views';
import { ViewQueue, type ViewThread } from '#services/views/view-queue';
import type { ReaderEvent } from '#threads/reader-api';

interface ReaderQueueOptions {
  db: CatalogDatabase;
  emit: (event: ReaderEvent) => void;
  excludedFolders: () => readonly string[];
  library: number;
  libraryUnread: () => number | undefined;
  tellOrders: () => void;
  thread: ViewThread;
  views: CatalogViews;
}

/** Wires a reader's `ViewQueue` with whole-library unread counts adjusted for locked hidden folders. */
export function createReaderQueue(options: ReaderQueueOptions): ViewQueue {
  const { db, emit, excludedFolders, library, libraryUnread, tellOrders, thread, views } = options;
  return new ViewQueue(
    views,
    {
      ...thread,
      unread: (spec) => {
        const unread = libraryUnread();
        return isWholeLibrary(spec) && unread !== undefined
          ? Promise.resolve(visibleLibraryUnread(db, library, unread, excludedFolders()))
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
