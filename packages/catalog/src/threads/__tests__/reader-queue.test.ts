import { entry, openCatalog, spec } from '#__tests__/fixtures';
import { NO_OVERLAY } from '#services/outbox/overlay';
import { CatalogViews } from '#services/views/catalog-views';
import { ViewOrders } from '#services/views/view-orders';
import type { ViewThread } from '#services/views/view-queue';
import { createReaderQueue } from '#threads/reader-queue';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

const WHOLE_LIBRARY = spec({ directoryId: '.', recursive: true });
const SUBFOLDER = spec({ directoryId: 'Private', recursive: true });

function setupQueue(options: { excluded?: string[]; libraryUnread?: number }) {
  const catalog = openCatalog();
  catalog.write([
    { entries: [entry('root.jpg'), entry('Private'), entry('Private/secret.jpg')], kind: 'list' },
  ]);
  const sources = {
    db: catalog.db,
    library: catalog.library,
    overlay: NO_OVERLAY,
    stored: catalog.stored,
  };
  const views = new CatalogViews(sources);
  const orders = new ViewOrders(sources);
  const { libraryUnread } = options;
  let { excluded = [] } = options;
  orders.setExcludedFolders(excluded);

  const threadUnread = vi.fn<ViewThread['unread']>((asked) =>
    Promise.resolve(orders.unread(asked)),
  );
  const queue = createReaderQueue({
    emit: () => null,
    excludedFolders: () => excluded,
    libraryUnread: () => libraryUnread,
    tellOrders: () => null,
    thread: {
      facets: (asked) => Promise.resolve(orders.facets(asked)),
      make: (asked, generation) => Promise.resolve(orders.make(asked, generation)),
      trashFiles: (...args) => Promise.resolve(orders.trashFiles(...args)),
      trashPlan: (...args) => Promise.resolve(orders.trashPlan(...args)),
      unread: threadUnread,
    },
    views,
  });
  onTestFinished(() => queue.stop());

  return {
    queue,
    setExcluded(next: string[]) {
      excluded = next;
      orders.setExcludedFolders(next);
    },
    threadUnread,
    views,
  };
}

describe('createReaderQueue unread routing', () => {
  test.each([
    {
      calls: 0,
      excluded: [],
      expected: 42,
      label: 'uses fast path for whole-library views without excluded folders',
      libraryUnread: 42,
      query: WHOLE_LIBRARY,
    },
    {
      calls: 1,
      excluded: ['Private'],
      expected: 1,
      label: 'delegates whole-library unread when folders are excluded',
      libraryUnread: 2,
      query: WHOLE_LIBRARY,
    },
    {
      calls: 1,
      excluded: [],
      expected: 2,
      label: 'delegates when libraryUnread is unknown',
      libraryUnread: undefined,
      query: WHOLE_LIBRARY,
    },
    {
      calls: 1,
      excluded: [],
      expected: 1,
      label: 'delegates when scope is a subfolder',
      libraryUnread: 2,
      query: SUBFOLDER,
    },
  ])('$label', async ({ calls, excluded, expected, libraryUnread, query }) => {
    const { queue, threadUnread, views } = setupQueue({ excluded, libraryUnread });
    views.open('v', query);

    expect((await queue.want('v'))?.unread).toBe(expected);
    expect(threadUnread).toHaveBeenCalledTimes(calls);
    if (calls > 0) {
      expect(threadUnread).toHaveBeenCalledWith(query);
    }
  });

  test('switches between fast path and views thread as excludedFolders changes', async () => {
    const { queue, setExcluded, threadUnread, views } = setupQueue({
      excluded: [],
      libraryUnread: 2,
    });
    views.open('all', WHOLE_LIBRARY);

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
