import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { findFileContents } from '#repositories/file-contents';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { sumMassChangesSince } from '#repositories/mirror-mass-changes';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { findNextMissingFile, hasMissingFiles, saveMissingFile } from '#repositories/missing-files';
import {
  findDeviceNote,
  findLowestDeviceSequence,
  listDevicesWithNotes,
} from '#repositories/notes';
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
import { afterAll, beforeAll, expect, test } from 'vitest';

// The host's notes and operation log tables are read by their indexes and primary keys, so large
// queues and logs cost a lookup each, never a full scan.

let db: HostDatabase;

beforeAll(() => {
  db = openHostDatabase(':memory:');
  saveMissingFile(db, {
    contentHash: null,
    loggedSequence: 1,
    modifiedTimeMs: 0,
    path: 'Trips/a.jpg',
    sizeBytes: 0,
  });
});

afterAll(() => {
  closeHostDatabase(db);
});

/** The query plans of `run`'s statements on `db`, by asking SQLite to explain each. */
function plansOf(run: () => void): string[] {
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

test('a device’s notes are found through notes_device_sequence', () => {
  const plans = plansOf(() => {
    findDeviceNote(db, { deviceId: 'laptop', sequence: 2 });
    findLowestDeviceSequence(db, 'laptop');
    listDevicesWithNotes(db);
  });
  expect(plans).toHaveLength(3);
  for (const plan of plans) {
    expect(plan).toMatch(/notes_device_sequence/u);
  }
});

test('the log’s entries, head, waiting changes and records are read by their primary keys', () => {
  const plans = plansOf(() => {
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
  const [plan = ''] = plansOf(() => findLowestMirrorConfirmation(db));
  expect(plan).toMatch(/SEARCH paired_devices USING INDEX sqlite_autoindex_paired_devices_1/u);
});

test('a mirror’s missing files are read by index, however many there are', () => {
  const plans = plansOf(() => {
    findNextMissingFile(db, null);
    findNextMissingFile(db, { loggedSequence: 2, path: 'Trips/a.jpg' });
    hasMissingFiles(db, 'Trips');
    findMirrorProgress(db);
    sumMassChangesSince(db, 0);
  });
  const nextOfEntry =
    'SEARCH missing_files USING INDEX missing_files_logged (logged_sequence=? AND path>?)';
  expect(plans).toEqual([
    'SCAN missing_files USING COVERING INDEX missing_files_logged',
    nextOfEntry,
    nextOfEntry,
    'SEARCH missing_files USING COVERING INDEX missing_files_logged (logged_sequence<?)',
    nextOfEntry,
    [
      'MULTI-INDEX OR',
      'INDEX 1',
      'SEARCH missing_files USING COVERING INDEX sqlite_autoindex_missing_files_1 (path=?)',
      'INDEX 2',
      'SEARCH missing_files USING COVERING INDEX sqlite_autoindex_missing_files_1 (path>? AND path<?)',
    ].join('\n'),
    'SEARCH mirror_progress USING INTEGER PRIMARY KEY (rowid=?)',
    'SEARCH mirror_mass_changes USING INDEX mirror_mass_changes_recorded_at (recorded_at_ms>?)',
  ]);
});
