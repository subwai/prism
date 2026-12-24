import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { Catalog, type CatalogEvent, STANDALONE_ROOT } from '@prism/catalog';
import { Listeners } from '@prism/shared';

const noop = () => null;

/**
 * `HostCatalogStore` backed by an in-memory standalone catalog (`:memory:`) with an attached
 * outbox file, avoiding reader/writer splits and full catalog file migrations in unit tests.
 */
export function createMemoryCatalogStore(options: {
  outboxFile: string;
  views?: boolean;
}): HostCatalogStore {
  const catalog = Catalog.inProcess(
    { file: ':memory:', kind: 'standalone', outbox: { file: options.outboxFile } },
    STANDALONE_ROOT,
    { views: options.views ?? false },
  );
  const viewListeners = new Listeners<{ event: CatalogEvent; generation: number }>();
  const unsubscribe = catalog.onEvent((event) => {
    viewListeners.tell({ event, generation: 1 });
  });
  return {
    activity: () => catalog.activity(),
    catalogFile: ':memory:',
    close: async () => {
      unsubscribe();
      await catalog.close();
    },
    findEntry: async (entryId: string) => {
      const [entry] = await catalog.call('numberedEntriesAt', [entryId]);
      return entry ?? null;
    },
    generation: 1,
    isReadOnlyNewer: false,
    onActivity: () => noop,
    onCatalogReplaced: () => noop,
    onViewEvent: (listener: (event: { event: CatalogEvent; generation: number }) => void) =>
      viewListeners.add(listener),
    saveBeforeQuitting: () => Promise.resolve(),
    unknownMigrations: [],
    updateRequiredMessage: null,
    withCatalog: <Result>(
      operation: (cat: Catalog, generation: number) => Promise<Result>,
    ): Promise<Result> => operation(catalog, 1),
  } as unknown as HostCatalogStore;
}
