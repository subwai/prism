import { entry, openCatalog } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import { entryNumberOf } from '#repositories/entries/entries';
import { scopeOrder } from '#repositories/entries/scope-orders';
import { KIND_CODES } from '#repositories/queries/codes';
import { isSiteCount, SORT_ORDERS } from '@prism/shared';
import { describe, expect, onTestFinished, test } from 'vitest';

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

function numberIn(catalog: ReturnType<typeof openCatalog>, id: string) {
  return entryNumberOf(catalog.db, catalog.library, id);
}

describe('recursive name scopeOrder typed-array concatenation', () => {
  test('returns empty typed arrays for an empty scope', () => {
    const catalog = openCatalog();
    const order = scopeOrder(
      catalog.db,
      catalog.library,
      { directoryId: '.', recursive: true },
      'name',
    );
    expect([...order.entries]).toEqual([]);
    expect([...order.kinds]).toEqual([]);
    expect(order.withoutValue).toBe(0);
  });

  test('handles folders-only and files-only scopes without empty-side artifacts', () => {
    const foldersOnly = openCatalog();
    foldersOnly.write([{ entries: [entry('b'), entry('a'), entry('a/nested')], kind: 'list' }]);
    const folderOrder = scopeOrder(
      foldersOnly.db,
      foldersOnly.library,
      { directoryId: '.', recursive: true },
      'name',
    );
    expect([...folderOrder.entries]).toEqual([
      numberIn(foldersOnly, 'a'),
      numberIn(foldersOnly, 'b'),
      numberIn(foldersOnly, 'a/nested'),
    ]);
    expect([...folderOrder.kinds]).toEqual([
      KIND_CODES.directory,
      KIND_CODES.directory,
      KIND_CODES.directory,
    ]);

    const filesOnly = openCatalog();
    filesOnly.write([
      { entries: [entry('b.jpg'), entry('a.mov', { kind: 'video' })], kind: 'list' },
    ]);
    const fileOrder = scopeOrder(
      filesOnly.db,
      filesOnly.library,
      { directoryId: '.', recursive: true },
      'name',
    );
    expect([...fileOrder.entries]).toEqual([
      numberIn(filesOnly, 'a.mov'),
      numberIn(filesOnly, 'b.jpg'),
    ]);
    expect([...fileOrder.kinds]).toEqual([KIND_CODES.video, KIND_CODES.image]);
  });

  test('concatenates folders before files across nested folders with matching kinds', () => {
    const catalog = openCatalog();
    catalog.write([
      {
        entries: [
          entry('root.jpg'),
          entry('a'),
          entry('b'),
          entry('a/sub'),
          entry('a/2.jpg'),
          entry('a/sub/clip.mov', { kind: 'video' }),
          entry('b/1.jpg'),
        ],
        kind: 'list',
      },
    ]);
    const order = scopeOrder(
      catalog.db,
      catalog.library,
      { directoryId: '.', recursive: true },
      'name',
    );
    expect([...order.entries]).toEqual([
      numberIn(catalog, 'a'),
      numberIn(catalog, 'b'),
      numberIn(catalog, 'a/sub'),
      numberIn(catalog, 'root.jpg'),
      numberIn(catalog, 'a/2.jpg'),
      numberIn(catalog, 'a/sub/clip.mov'),
      numberIn(catalog, 'b/1.jpg'),
    ]);
    expect([...order.kinds]).toEqual([
      KIND_CODES.directory,
      KIND_CODES.directory,
      KIND_CODES.directory,
      KIND_CODES.image,
      KIND_CODES.image,
      KIND_CODES.video,
      KIND_CODES.image,
    ]);
    expect(order.withoutValue).toBe(0);
  });
});
