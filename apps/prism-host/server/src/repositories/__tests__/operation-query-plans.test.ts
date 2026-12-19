import { openHostDatabase } from '#database/open';
import { findFileContents } from '#repositories/file-contents';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead } from '#repositories/operation-log-head';
import {
  findOldestOperationSequence,
  listOperationSizesAfter,
  listOperationTextsAfter,
} from '#repositories/operations';
import {
  findEarliestPendingReadyAt,
  findNextReadyPendingOperation,
} from '#repositories/pending-operations';
import { findNewestPrimaryRecord, listPrimaryRecords } from '#repositories/primary-records';
import { expect, test } from 'vitest';

// The operation log's tables are read by their primary keys, so a log of millions of entries and a
// table of every file's contents cost a lookup each, never a scan.

/** The query plans of `run`'s statements on `db`, by asking SQLite to explain each. */
function plansOf(db: ReturnType<typeof openHostDatabase>, run: () => void): string[] {
  const plans: string[] = [];
  const prepare = db.$client.prepare.bind(db.$client);
  db.$client.prepare = (text: string) => {
    if (/^\s*select/iu.test(text)) {
      const parameterCount = text.split('?').length - 1;
      const parameters = Array.from({ length: parameterCount }, () => null);
      const rows = prepare(`EXPLAIN QUERY PLAN ${text}`).all(...parameters);
      plans.push(rows.map((row) => String(row.detail)).join('\n'));
    }
    return prepare(text);
  };
  try {
    run();
  } finally {
    db.$client.prepare = prepare;
  }
  return plans;
}

test('the log’s entries, head, waiting changes and records are read by their primary keys', () => {
  const db = openHostDatabase(':memory:');
  const plans = plansOf(db, () => {
    listOperationTextsAfter(db, { afterSequence: 0, limit: 10 });
    listOperationSizesAfter(db, { afterSequence: 0, limit: 10 });
    findOldestOperationSequence(db);
    findOperationLogHead(db);
    findNextReadyPendingOperation(db, 1000);
    findEarliestPendingReadyAt(db);
    findNewestPrimaryRecord(db);
    listPrimaryRecords(db, 10);
    findFileContents(db, 'Trips/a.jpg');
  });
  // A table walked in order of its integer primary key with a limit, as for the oldest or newest
  // row, reads only that many rows: SQLite shows it as a plain `SCAN`, with no sort.
  expect(plans).toEqual([
    'SEARCH operations USING INTEGER PRIMARY KEY (rowid>?)',
    'SEARCH operations USING INTEGER PRIMARY KEY (rowid>?)',
    'SCAN operations',
    'SEARCH operation_log_head USING INTEGER PRIMARY KEY (rowid=?)',
    'SEARCH pending_operations USING INDEX pending_operations_ready_at (ready_at_ms<?)',
    'SEARCH pending_operations USING COVERING INDEX pending_operations_ready_at',
    'SCAN primary_records',
    'SCAN primary_records',
    'SEARCH file_contents USING INDEX sqlite_autoindex_file_contents_1 (path=?)',
  ]);
});

test('mirrors’ confirmations look each mirror up by its device ID', () => {
  const db = openHostDatabase(':memory:');
  const [plan = ''] = plansOf(db, () => findLowestMirrorConfirmation(db));
  expect(plan).toMatch(/SEARCH paired_devices USING INDEX sqlite_autoindex_paired_devices_1/u);
});
