import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import { scopeOrder } from '#repositories/entries/scope-orders';
import { isSiteCount, SORT_ORDERS } from '@prism/shared';
import { expect, onTestFinished, test } from 'vitest';

/** The query plans of the orders `read` makes, one line of SQLite's plan each. */
function plansOf(read: (db: ReturnType<typeof catalogDatabase>) => void) {
  const database = openIndexToWrite(':memory:');
  onTestFinished(() => database.close());
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  database.prepare = ((text: string) => {
    const statement = prepare(text);
    if (text.includes('json_group_array')) {
      const get = statement.get.bind(statement);
      statement.get = ((...params: never[]) => {
        const plan = prepare(`EXPLAIN QUERY PLAN ${text}`).all(...params);
        plans.push(plan.map((row) => String(row.detail)).join('\n'));
        return get(...params);
      }) as typeof statement.get;
    }
    return statement;
  }) as typeof database.prepare;
  read(catalogDatabase(database));
  return plans;
}

// Each view, whatever its mode or depth, reads the order of its scope: a folder's own
// entries, or with its subfolders, every entry inside it.
const SCOPES = [
  { directoryId: 'Trips', recursive: false },
  { directoryId: 'Trips', recursive: true },
  { directoryId: '.', recursive: true },
];

test.each(SCOPES)('every sort of %o reads its entries through an index', (scope) => {
  for (const sort of SORT_ORDERS.filter((order) => !isSiteCount(order))) {
    const plans = plansOf((db) => scopeOrder(db, 1, scope, sort));
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      // A scan of `entries` with no index would read the whole catalog.
      expect(plan).not.toMatch(/SCAN entries(?! USING)/u);
      expect(plan).toMatch(/USING (?:COVERING )?INDEX/u);
    }
  }
});
