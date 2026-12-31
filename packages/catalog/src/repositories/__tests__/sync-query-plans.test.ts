import { openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import {
  changedEntriesSince,
  countStructuralEntryChangesSince,
  foldersWithMediaChangedSince,
} from '#repositories/entries/sync-entries';
import { changedEntryAdjustmentsSince } from '#repositories/entry-adjustments';
import { changedEntryTagsSince } from '#repositories/entry-tags';
import { changedFolderRatingsSince } from '#repositories/folder-ratings';
import { changedFoldersSince } from '#repositories/folders';
import { changedIndexedFoldersSince } from '#repositories/indexed-folders';
import {
  deleteRemovedRowsBefore,
  maxPrunableChangeNumber,
  removedRowsSince,
} from '#repositories/removed-rows';
import { expect, test } from 'vitest';

test('all catch-up range queries use their named change-number indexes with no temp B-tree', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);

  const cases: { covering?: boolean; index: string; run: () => void }[] = [
    {
      index: 'entries_change',
      run: () => {
        changedEntriesSince(db, 1, { limit: 4096, sinceChangeNumber: 0, upToChangeNumber: 100 });
        changedEntriesSince(db, 1, {
          after: { changeNumber: 5, entry: 10 },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
        foldersWithMediaChangedSince(db, 1, 0);
      },
    },
    {
      covering: true,
      index: 'entries_structural_change',
      run: () => {
        countStructuralEntryChangesSince(db, 1, 0, 1000);
      },
    },
    {
      index: 'folders_change',
      run: () => {
        changedFoldersSince(db, 1, { limit: 4096, sinceChangeNumber: 0, upToChangeNumber: 100 });
        changedFoldersSince(db, 1, {
          after: { changeNumber: 5, folder: 2 },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'entry_tags_change',
      run: () => {
        changedEntryTagsSince(db, 1, { limit: 4096, sinceChangeNumber: 0, upToChangeNumber: 100 });
        changedEntryTagsSince(db, 1, {
          after: { changeNumber: 5, entry: 10, tag: 'beach' },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'entry_adjustments_change',
      run: () => {
        changedEntryAdjustmentsSince(db, 1, {
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
        changedEntryAdjustmentsSince(db, 1, {
          after: { changeNumber: 5, entry: 10 },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'folder_ratings_change',
      run: () => {
        changedFolderRatingsSince(db, 1, {
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
        changedFolderRatingsSince(db, 1, {
          after: { changeNumber: 5, path: 'Trips' },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'indexed_folders_change',
      run: () => {
        changedIndexedFoldersSince(db, 1, {
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
        changedIndexedFoldersSince(db, 1, {
          after: { changeNumber: 5, directoryId: 'Trips' },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'removed_rows_change',
      run: () => {
        removedRowsSince(db, 1, { limit: 4096, sinceChangeNumber: 0, upToChangeNumber: 100 });
        removedRowsSince(db, 1, {
          after: { changeNumber: 5, id: 1 },
          limit: 4096,
          sinceChangeNumber: 0,
          upToChangeNumber: 100,
        });
      },
    },
    {
      index: 'removed_rows_removed_at',
      run: () => {
        maxPrunableChangeNumber(db, Date.now());
        deleteRemovedRowsBefore(db, Date.now());
      },
    },
  ];

  for (const { covering, index, run } of cases) {
    const plans = explainPlans(database, run);
    expect(plans.length).toBeGreaterThan(0);
    const pattern = covering
      ? new RegExp(`USING COVERING INDEX ${index}\\b`, 'u')
      : new RegExp(`USING (?:COVERING )?INDEX ${index}\\b`, 'u');
    for (const plan of plans) {
      expect(plan).toMatch(pattern);
      expect(plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/u);
    }
  }
});
