import { details, entry, openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { readCatalogMeta } from '#repositories/catalog-meta';
import { countStructuralEntryChangesSince } from '#repositories/entries/sync-entries';
import { registerLibrary } from '#repositories/libraries';
import { writeCatalog } from '#services/writes/write-catalog';
import { expect, test } from 'vitest';

test('countStructuralEntryChangesSince counts only details_only = 0 rows via covering partial index', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);
  const library = registerLibrary(db, '/library-a');
  const otherLibrary = registerLibrary(db, '/library-b');

  // Batch 1 (structural): 1 folder + 4 photos => 5 structural rows at change_number 1.
  writeCatalog(db, library, [
    {
      entries: [
        entry('Trips'),
        entry('Trips/a.jpg'),
        entry('Trips/b.jpg'),
        entry('Trips/c.jpg'),
        entry('Trips/d.jpg'),
      ],
      kind: 'list',
    },
  ]);
  const afterBatch1 = readCatalogMeta(db)?.changeNumber ?? 0;

  // Batch 2 (details-only): update details on 3 photos -> details_only = 1 on those rows.
  writeCatalog(db, library, [
    {
      details: [
        details('Trips/a.jpg', { camera: 'Sony A7', rating: 5 }),
        details('Trips/b.jpg', { camera: 'Sony A7', rating: 4 }),
        details('Trips/c.jpg', { camera: 'Canon R5', rating: 3 }),
      ],
      kind: 'storeDetails',
    },
  ]);
  const afterDetails = readCatalogMeta(db)?.changeNumber ?? 0;

  // Batch 3 (structural): add 2 more photos in library, plus 3 in another library.
  writeCatalog(db, library, [
    { entries: [entry('Trips/e.jpg'), entry('Trips/f.jpg')], kind: 'list' },
  ]);
  writeCatalog(db, otherLibrary, [
    { entries: [entry('Other'), entry('Other/x.jpg'), entry('Other/y.jpg')], kind: 'list' },
  ]);
  const latestChange = readCatalogMeta(db)?.changeNumber ?? 0;

  // From 0: Batch 1 had 5 structural rows, 3 of which later flipped to details_only = 1,
  // leaving 2 structural rows from Batch 1 ('Trips', 'd.jpg') + 2 from Batch 3 ('e.jpg', 'f.jpg') = 4.
  expect(countStructuralEntryChangesSince(db, library, 0, 100)).toBe(4);
  // Since Batch 1: details-only updates in Batch 2 are ignored; only Batch 3's 2 rows count.
  expect(countStructuralEntryChangesSince(db, library, afterBatch1, 100)).toBe(2);
  // Since details batch: still the 2 structural rows from Batch 3.
  expect(countStructuralEntryChangesSince(db, library, afterDetails, 100)).toBe(2);
  // At latest change number: nothing newer.
  expect(countStructuralEntryChangesSince(db, library, latestChange, 100)).toBe(0);
  // Cap stops counting once reached.
  expect(countStructuralEntryChangesSince(db, library, 0, 2)).toBe(2);
  // Library isolation: otherLibrary's 3 structural rows are counted separately.
  expect(countStructuralEntryChangesSince(db, otherLibrary, 0, 100)).toBe(3);

  // Verify SQLite satisfies the query completely from the covering partial index.
  const plans = explainPlans(database, () => {
    countStructuralEntryChangesSince(db, library, afterBatch1, 100);
  });
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatch(
    /SEARCH entries USING COVERING INDEX entries_structural_change \(library=\? AND change_number>\?\)/u,
  );
  expect(plans[0]).not.toMatch(/TEMP B-TREE/u);
});
