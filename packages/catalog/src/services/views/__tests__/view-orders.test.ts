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
  const overlay: Overlay = { ...NO_OVERLAY, addsIn };
  const orders = new ViewOrders(
    { db: catalog.db, library: catalog.library, overlay, stored: catalog.stored },
    maxOrderCacheBytes === undefined ? undefined : { maxOrderCacheBytes },
  );

  return {
    addsIn,
    catalog,
    orders,
    resetCounts() {
      scopeQueries = 0;
      addsIn.mockClear();
    },
    scopeQueries: () => scopeQueries,
  };
}

describe('ViewOrders bounded LRU caching', () => {
  test('serves cache hits within the byte cap and evicts least-recently-used orders past the cap', () => {
    // 6 entries = 6 * (4 + 1) = 30 bytes per ScopeOrder; 70 bytes fits 2 orders, evicts on the 3rd.
    const { addsIn, catalog, orders, resetCounts, scopeQueries } = setupOrders(70);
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

    // First call populates both `#orders` and `#overlaid` (30 bytes).
    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(1);
    expect(addsIn).toHaveBeenCalledTimes(1);

    // Same scope and sort with different direction hits `#overlaid` without querying SQLite.
    expect(orders.make(nameDesc, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(1);
    expect(addsIn).toHaveBeenCalledTimes(1);

    // Second sort fits in the 70-byte cap (60 bytes total).
    expect(orders.make(bySize, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(2);
    expect(addsIn).toHaveBeenCalledTimes(2);

    // Touch `name` so `size` becomes least recently used.
    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(2);
    expect(addsIn).toHaveBeenCalledTimes(2);

    // Third sort exceeds 70 bytes and evicts `size`, keeping `name` and `created`.
    expect(orders.make(byCreated, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(3);
    expect(addsIn).toHaveBeenCalledTimes(3);

    resetCounts();
    // `name` stayed cached.
    expect(orders.make(nameAsc, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(0);
    expect(addsIn).not.toHaveBeenCalled();

    // `size` was evicted, so asking for it queries SQLite and overlay again.
    expect(orders.make(bySize, 1).entries).toHaveLength(6);
    expect(scopeQueries()).toBe(1);
    expect(addsIn).toHaveBeenCalledTimes(1);
  });

  test('clears cached orders when the generation changes', () => {
    const { addsIn, catalog, orders, resetCounts, scopeQueries } = setupOrders(1024);
    catalog.write([{ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' }]);

    const query = spec({ sort: 'name' });
    orders.make(query, 1);
    expect(scopeQueries()).toBe(1);
    expect(addsIn).toHaveBeenCalledTimes(1);

    resetCounts();
    orders.make(query, 1);
    expect(scopeQueries()).toBe(0);
    expect(addsIn).not.toHaveBeenCalled();

    // Next generation drops both `#orders` and `#overlaid`.
    orders.make(query, 2);
    expect(scopeQueries()).toBe(1);
    expect(addsIn).toHaveBeenCalledTimes(1);
  });

  test('handles empty scopes and orders larger than the byte cap without throwing', () => {
    const { catalog, orders, resetCounts, scopeQueries } = setupOrders(10);

    // Empty scope has 0 byteLength; sizeCalculation clamps to 1 so it caches cleanly.
    expect(orders.make(spec({ sort: 'name' }), 1).entries).toHaveLength(0);
    expect(scopeQueries()).toBe(1);
    expect(orders.make(spec({ descending: true, sort: 'name' }), 1).entries).toHaveLength(0);
    expect(scopeQueries()).toBe(1);

    // 4 entries = 20 bytes > 10-byte cap: returns the order without caching or throwing.
    catalog.write([
      { entries: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map((id) => entry(id)), kind: 'list' },
    ]);
    resetCounts();
    expect(orders.make(spec({ sort: 'name' }), 2).entries).toHaveLength(4);
    expect(orders.make(spec({ sort: 'name' }), 2).entries).toHaveLength(4);
    expect(scopeQueries()).toBe(2);
  });
});
