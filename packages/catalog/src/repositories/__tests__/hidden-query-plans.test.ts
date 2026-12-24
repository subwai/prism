import { openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import {
  excludedEntryNumbers,
  existingFoldersAt,
  visibleContentsOf,
  visibleSubfoldersWithCovers,
} from '#repositories/entries/hidden-entries';
import { registerLibrary } from '#repositories/libraries';
import { writeCatalog } from '#services/writes/write-catalog';
import { expect, test } from 'vitest';

test('hidden folder queries use named indexes and never scan entries or folders', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);
  const library = registerLibrary(db, '/library');
  writeCatalog(db, library, [
    {
      entries: [
        { id: '2024', kind: 'directory', name: '2024', parentId: '.' },
        { id: '2024/Private', kind: 'directory', name: 'Private', parentId: '2024' },
        { id: '2024/Public', kind: 'directory', name: 'Public', parentId: '2024' },
        {
          id: '2024/Private/secret.jpg',
          kind: 'image',
          metadata: { accessedMs: 0, createdMs: 0, modifiedMs: 1000, size: 10 },
          name: 'secret.jpg',
          parentId: '2024/Private',
        },
      ],
      kind: 'list',
    },
  ]);

  const excludedPlans = explainPlans(database, () => {
    excludedEntryNumbers(db, library, ['2024/Private']);
  });
  expect(excludedPlans.length).toBeGreaterThanOrEqual(3);
  expect(excludedPlans[0]).toMatch(/USING (?:COVERING )?INDEX entries_name/u);
  expect(excludedPlans[1]).toMatch(/USING INDEX folders_path/u);
  expect(excludedPlans[2]).toMatch(/USING INDEX folders_key/u);
  expect(excludedPlans[3]).toMatch(/USING (?:COVERING )?INDEX entries_parent/u);

  const lookupPlans = explainPlans(database, () => {
    existingFoldersAt(db, library, ['2024/Private']);
    visibleContentsOf(db, library, '2024', ['Private']);
    visibleSubfoldersWithCovers(db, library, '2024', ['Private'], 2);
  });
  expect(lookupPlans).toHaveLength(3);
  expect(lookupPlans[0]).toMatch(/USING (?:COVERING )?INDEX entries_name/u);
  expect(lookupPlans[1]).toMatch(/USING (?:COVERING )?INDEX entries_parent/u);
  expect(lookupPlans[2]).toMatch(/USING INDEX entries_folders_with_covers/u);
});
