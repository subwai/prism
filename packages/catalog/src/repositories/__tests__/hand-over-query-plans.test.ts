import { openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { countDetailsReadAfter, detailsReadAfter } from '#repositories/entries/hand-over-entries';
import {
  countHandedOverFiles,
  dropHandedOverFile,
  handedOverFileAt,
  hasHandedOverFiles,
} from '#repositories/handed-over-files';
import { expect, test } from 'vitest';

// A hand-over reads a whole library a page at a time, and its receiver looks up every photo the
// details reader takes, so each query must be a range or a lookup of an index, never a scan.

test('a hand-over page is a range of entries_kind, in order of entry number', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);

  const plans = explainPlans(database, () => {
    detailsReadAfter(db, 1, { after: 0, kind: 1, limit: 500 });
    countDetailsReadAfter(db, 1, { after: 0, kind: 1 });
  });

  expect(plans).toHaveLength(2);
  expect(plans[1]).toMatch(
    /SEARCH entries USING INDEX entries_kind \(library=\? AND kind=\? AND rowid>\?\)/u,
  );
  expect(plans[0]).toMatch(
    /SEARCH entries USING INDEX entries_kind \(library=\? AND kind=\? AND rowid>\?\)/u,
  );
  expect(plans[0]).not.toMatch(/TEMP B-TREE/u);
});

test('handed-over files are found by their library and path through the primary key', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);

  const plans = explainPlans(database, () => {
    handedOverFileAt(db, 1, 'trip/a.jpg');
    dropHandedOverFile(db, 1, 'trip/a.jpg');
    hasHandedOverFiles(db, 1);
    countHandedOverFiles(db, 1);
  });

  expect(plans).toHaveLength(4);
  for (const plan of plans) {
    expect(plan).toMatch(
      /USING (?:COVERING )?INDEX sqlite_autoindex_handed_over_files_1 \(library=\?/u,
    );
  }
});
