import { entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { entryNumberOf } from '#repositories/entries/entries';
import { scopeOrder } from '#repositories/entries/scope-orders';
import { KIND_CODES } from '#repositories/queries/codes';
import { isSiteCount, SORT_ORDERS } from '@prism/shared';
import { describe, expect, test } from 'vitest';

const { directory, image, video } = KIND_CODES;

// Each view, whatever its mode or depth, reads the order of its scope: a folder's own
// entries, or with its subfolders, every entry inside it.
const SCOPES = [
  { directoryId: 'Trips', recursive: false },
  { directoryId: 'Trips', recursive: true },
  { directoryId: '.', recursive: true },
];

test.each(SCOPES)('every sort of %o reads its entries through an index', (scope) => {
  const database = openDatabase();
  const db = catalogDatabase(database);
  for (const sort of SORT_ORDERS.filter((order) => !isSiteCount(order))) {
    const plans = explainPlans(database, () => scopeOrder(db, 1, scope, sort));
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      // A scan of `entries` with no index would read the whole catalog.
      expect(plan).not.toMatch(/SCAN entries(?! USING)/u);
      expect(plan).toMatch(/USING (?:COVERING )?INDEX/u);
    }
  }
});

describe('recursive name scopeOrder typed-array concatenation', () => {
  test.each([
    { entries: [], expectedIds: [], expectedKinds: [], label: 'empty scope' },
    {
      entries: [entry('b'), entry('a'), entry('a/nested')],
      expectedIds: ['a', 'b', 'a/nested'],
      expectedKinds: [directory, directory, directory],
      label: 'folders-only scope',
    },
    {
      entries: [entry('b.jpg'), entry('a.mov', { kind: 'video' })],
      expectedIds: ['a.mov', 'b.jpg'],
      expectedKinds: [video, image],
      label: 'files-only scope',
    },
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
      expectedIds: ['a', 'b', 'a/sub', 'root.jpg', 'a/2.jpg', 'a/sub/clip.mov', 'b/1.jpg'],
      expectedKinds: [directory, directory, directory, image, image, video, image],
      label: 'mixed nested folders and files',
    },
  ])('handles $label', ({ entries, expectedIds, expectedKinds }) => {
    const catalog = openCatalog();
    if (entries.length > 0) {
      catalog.write([{ entries, kind: 'list' }]);
    }
    const order = scopeOrder(
      catalog.db,
      catalog.library,
      { directoryId: '.', recursive: true },
      'name',
    );
    expect([...order.entries]).toEqual(
      expectedIds.map((id) => entryNumberOf(catalog.db, catalog.library, id)),
    );
    expect([...order.kinds]).toEqual(expectedKinds);
    expect(order.withoutValue).toBe(0);
  });
});
