import { entry, openCatalog, openDatabase, spec } from '#__tests__/fixtures';
import { NO_OVERLAY, type Overlay } from '#services/outbox/overlay';
import { ViewOrders } from '#services/views/view-orders';
import { describe, expect, test, vi } from 'vitest';

function setupOrders(maxOrderCacheBytes?: number) {
  const database = openDatabase();
  let scopeQueries = 0;
  const prepare = database.prepare.bind(database);
  database.prepare = ((text: string) => {
    const statement = prepare(text);
    if (text.includes('json_group_array')) {
      const get = statement.get.bind(statement);
      statement.get = ((...params: never[]) => {
        scopeQueries += 1;
        return get(...params);
      }) as typeof statement.get;
    }
    return statement;
  }) as typeof database.prepare;

  const catalog = openCatalog('/library', database);
  const addsIn = vi.fn<Overlay['addsIn']>((scope) => NO_OVERLAY.addsIn(scope));
  const orders = new ViewOrders(
    {
      db: catalog.db,
      library: catalog.library,
      overlay: { ...NO_OVERLAY, addsIn },
      stored: catalog.stored,
    },
    maxOrderCacheBytes === undefined ? undefined : { maxOrderCacheBytes },
  );

  return {
    catalog,
    counts: () => ({ adds: addsIn.mock.calls.length, queries: scopeQueries }),
    orders,
    resetCounts() {
      scopeQueries = 0;
      addsIn.mockClear();
    },
  };
}

describe('ViewOrders bounded LRU caching', () => {
  test('serves cache hits within the byte cap and evicts least-recently-used orders past the cap', () => {
    // 6 entries = 30 bytes per ScopeOrder; 70 bytes fits 2 orders and evicts on the 3rd.
    const { catalog, counts, orders, resetCounts } = setupOrders(70);
    catalog.write([
      {
        entries: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg'].map((id) => entry(id)),
        kind: 'list',
      },
    ]);

    const nameAsc = spec({ sort: 'name' });
    const nameDesc = spec({ descending: true, sort: 'name' });
    const bySize = spec({ sort: 'size' });
    const byCreated = spec({ sort: 'created' });

    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 1, queries: 1 });

    // Reversing direction reuses the overlaid cache without hitting SQLite.
    expect(orders.make(nameDesc, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 1, queries: 1 });

    // Second sort fits (60 B <= 70 B); touching `name` makes `size` least recently used.
    expect(orders.make(bySize, 1).entries).toHaveLength(6);
    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 2, queries: 2 });

    // Third sort exceeds 70 B and evicts `size`, keeping `name` and `created`.
    expect(orders.make(byCreated, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 3, queries: 3 });

    resetCounts();
    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 0, queries: 0 });

    expect(orders.make(bySize, 1).entries).toHaveLength(6);
    expect(counts()).toEqual({ adds: 1, queries: 1 });
  });

  test('clears cached orders when the generation changes', () => {
    const { catalog, counts, orders, resetCounts } = setupOrders(1024);
    catalog.write([{ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' }]);
    const query = spec({ sort: 'name' });

    orders.make(query, 1);
    expect(counts()).toEqual({ adds: 1, queries: 1 });

    resetCounts();
    orders.make(query, 1);
    expect(counts()).toEqual({ adds: 0, queries: 0 });

    orders.make(query, 2);
    expect(counts()).toEqual({ adds: 1, queries: 1 });
  });

  test('handles empty scopes and orders larger than the byte cap without throwing', () => {
    const { catalog, counts, orders, resetCounts } = setupOrders(10);

    expect(orders.make(spec({ sort: 'name' }), 1).entries).toHaveLength(0);
    expect(orders.make(spec({ descending: true, sort: 'name' }), 1).entries).toHaveLength(0);
    expect(counts().queries).toBe(1);

    // 4 entries = 20 bytes > 10-byte cap: returns the order without caching or throwing.
    catalog.write([
      { entries: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map((id) => entry(id)), kind: 'list' },
    ]);
    resetCounts();
    expect(orders.make(spec({ sort: 'name' }), 2).entries).toHaveLength(4);
    expect(orders.make(spec({ sort: 'name' }), 2).entries).toHaveLength(4);
    expect(counts().queries).toBe(2);
  });
});
