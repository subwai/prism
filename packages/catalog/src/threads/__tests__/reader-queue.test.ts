import { entry, openCatalog, spec } from '#__tests__/fixtures';
import { NO_OVERLAY } from '#services/outbox/overlay';
import { CatalogViews } from '#services/views/catalog-views';
import { ViewOrders } from '#services/views/view-orders';
import type { ViewThread } from '#services/views/view-queue';
import { createReaderQueue } from '#threads/reader-queue';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

function setupQueue(options: { excluded?: string[]; libraryUnread?: number }) {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [entry('root.jpg'), entry('Private'), entry('Private/secret.jpg')],
      kind: 'list',
    },
  ]);
  const sources = {
    db: catalog.db,
    library: catalog.library,
    overlay: NO_OVERLAY,
    stored: catalog.stored,
  };
  const views = new CatalogViews(sources);
  const orders = new ViewOrders(sources);
  let { excluded = [], libraryUnread } = options;
  orders.setExcludedFolders(excluded);

  const threadUnread = vi.fn<ViewThread['unread']>((asked) =>
    Promise.resolve(orders.unread(asked)),
  );
  const thread: ViewThread = {
    facets: (asked) => Promise.resolve(orders.facets(asked)),
    make: (asked, generation) => Promise.resolve(orders.make(asked, generation)),
    trashFiles: (folderId, matches, choices) =>
      Promise.resolve(orders.trashFiles(folderId, matches, choices)),
    trashPlan: (folderId, matches, choices) =>
      Promise.resolve(orders.trashPlan(folderId, matches, choices)),
    unread: threadUnread,
  };
  const queue = createReaderQueue({
    emit: () => null,
    excludedFolders: () => excluded,
    libraryUnread: () => libraryUnread,
    tellOrders: () => null,
    thread,
    views,
  });
  onTestFinished(() => queue.stop());

  return {
    queue,
    setExcluded(next: string[]) {
      excluded = next;
      orders.setExcludedFolders(next);
    },
    setLibraryUnread(next: number | undefined) {
      libraryUnread = next;
    },
    threadUnread,
    views,
  };
}

describe('createReaderQueue unread routing', () => {
  test('uses the fast path for whole-library views when no folders are excluded', async () => {
    const { queue, threadUnread, views } = setupQueue({ excluded: [], libraryUnread: 42 });
    views.open('all', spec({ directoryId: '.', recursive: true }));

    const version = await queue.want('all');
    expect(version?.unread).toBe(42);
    expect(threadUnread).not.toHaveBeenCalled();
  });

  test('delegates whole-library unread to the views thread when excludedFolders is non-empty', async () => {
    const { queue, threadUnread, views } = setupQueue({
      excluded: ['Private'],
      libraryUnread: 2,
    });
    const wholeLibrary = spec({ directoryId: '.', recursive: true });
    views.open('all', wholeLibrary);

    const version = await queue.want('all');
    // Only `root.jpg` is visible and unread; `Private/secret.jpg` is excluded on the views thread.
    expect(version?.unread).toBe(1);
    expect(threadUnread).toHaveBeenCalledTimes(1);
    expect(threadUnread).toHaveBeenCalledWith(wholeLibrary);
  });

  test('delegates to the views thread when libraryUnread is unknown or scope is not the whole library', async () => {
    const { queue, setLibraryUnread, threadUnread, views } = setupQueue({
      excluded: [],
      libraryUnread: undefined,
    });
    const wholeLibrary = spec({ directoryId: '.', recursive: true });
    views.open('all', wholeLibrary);
    expect((await queue.want('all'))?.unread).toBe(2);
    expect(threadUnread).toHaveBeenCalledTimes(1);

    // Once libraryUnread is known, a subfolder view still delegates to the views thread.
    setLibraryUnread(2);
    const subfolder = spec({ directoryId: 'Private', recursive: true });
    views.open('sub', subfolder);
    expect((await queue.want('sub'))?.unread).toBe(1);
    expect(threadUnread).toHaveBeenCalledTimes(2);
    expect(threadUnread).toHaveBeenLastCalledWith(subfolder);
  });

  test('switches between fast path and views thread as excludedFolders changes', async () => {
    const { queue, setExcluded, threadUnread, views } = setupQueue({
      excluded: [],
      libraryUnread: 2,
    });
    views.open('all', spec({ directoryId: '.', recursive: true }));

    expect((await queue.want('all'))?.unread).toBe(2);
    expect(threadUnread).not.toHaveBeenCalled();

    setExcluded(['Private']);
    queue.changed(false);
    expect((await queue.want('all'))?.unread).toBe(1);
    expect(threadUnread).toHaveBeenCalledTimes(1);

    setExcluded([]);
    queue.changed(false);
    expect((await queue.want('all'))?.unread).toBe(2);
    expect(threadUnread).toHaveBeenCalledTimes(1);
  });
});
