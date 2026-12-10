import { openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import {
  changedEntriesSince,
  countStructuralEntryChangesSince,
} from '#repositories/entries/sync-entries';
import { changedEntryTagsSince } from '#repositories/entry-tags';
import { changedFolderRatingsSince } from '#repositories/folder-ratings';
import { changedFoldersSince } from '#repositories/folders';
import { changedIndexedFoldersSince } from '#repositories/indexed-folders';
import {
  deleteRemovedRowsBefore,
  hasRemovedRowsAtChange,
  maxPrunableChangeNumber,
  removedRowsSince,
} from '#repositories/removed-rows';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { expect, test, vi } from 'vitest';

/**
 * Captures the `EXPLAIN QUERY PLAN` for every SQL statement executed during `run`.
 * Every large-table sync query must name and use its index with no temp B-tree sort.
 */
function explainPlans(database: DatabaseSync, run: () => void): string[] {
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  const spy = vi.spyOn(database, 'prepare').mockImplementation((text) => {
    const statement = prepare(text);
    const explain = (...params: SQLInputValue[]) => {
      plans.push(
        prepare(`EXPLAIN QUERY PLAN ${text}`)
          .all(...params)
          .map((row) => String(row.detail))
          .join('\n'),
      );
    };
    const origAll = statement.all.bind(statement);
    const origGet = statement.get.bind(statement);
    const origRun = statement.run.bind(statement);
    vi.spyOn(statement, 'all').mockImplementation((...params) => {
      explain(...(params as SQLInputValue[]));
      return origAll(...params);
    });
    vi.spyOn(statement, 'get').mockImplementation((...params) => {
      explain(...(params as SQLInputValue[]));
      return origGet(...params);
    });
    vi.spyOn(statement, 'run').mockImplementation((...params) => {
      explain(...(params as SQLInputValue[]));
      return origRun(...params);
    });
    return statement;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return plans;
}

test('all catch-up range queries use their named change-number indexes with no temp B-tree', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);

  const cases: { index: string; run: () => void }[] = [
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
        hasRemovedRowsAtChange(db, 1, 5);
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

  for (const { index, run } of cases) {
    const plans = explainPlans(database, run);
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(plan).toMatch(new RegExp(`USING (?:COVERING )?INDEX ${index}\\b`, 'u'));
      expect(plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/u);
    }
  }
});
