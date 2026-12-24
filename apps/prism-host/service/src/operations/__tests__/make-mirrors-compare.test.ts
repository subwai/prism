import { type HostDatabase, openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { readOperationPage } from '#operations/for-mirrors/operation-page';
import { makeMirrorsCompare } from '#operations/make-mirrors-compare';
import { appendOperation } from '#operations/operation-log';
import { addChangesToLog } from '#operations/waiting-changes';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { countPendingOperations } from '#repositories/pending-operations';
import { expect, test } from 'vitest';

/** A primary's database with `entryCount` entries in its log, and a paired mirror. */
function makePrimary(entryCount: number): HostDatabase {
  const db = openHostDatabase(':memory:');
  keepTestPrimaryRecord(db, {
    hostKey: TEST_HOST_KEY,
    owner: pairDevice(db, 'owner-mac', 'owner'),
  });
  pairDevice(db, 'mirror', 'viewer');
  for (let index = 1; index <= entryCount; index += 1) {
    logFolder(db, `Folder ${index}`);
  }
  return db;
}

function logFolder(db: HostDatabase, path: string): void {
  appendOperation(db, {
    change: { kind: 'add-folder', path },
    recordedAtMs: 0,
    source: 'prism',
    writer: { epoch: 1, primaryNumber: 1 },
  });
}

/** What a mirror hears that asks for the entries after `afterSequence`. */
const pull = (db: HostDatabase, afterSequence: number) =>
  readOperationPage(db, { deviceId: 'mirror', nowMs: 0, request: { afterSequence } });

test.each([
  { afterSequence: 3, entryCount: 3, mirror: 'has every entry' },
  { afterSequence: 1, entryCount: 3, mirror: 'is behind' },
  { afterSequence: 0, entryCount: 0, mirror: 'followed a log with no entries' },
])('sends a mirror that $mirror to compare', ({ afterSequence, entryCount }) => {
  const db = makePrimary(entryCount);
  makeMirrorsCompare(db);
  expect(pull(db, afterSequence)).toEqual({ kind: 'trimmed', oldestSequence: entryCount + 2 });
});

test('carries the log on after the comparison, without the changes that waited', () => {
  const db = makePrimary(2);
  addChangesToLog(db, {
    changes: [{ kind: 'folder-added', path: 'In the old folder' }],
    readyAtMs: 0,
    source: 'outside',
  });
  makeMirrorsCompare(db);
  expect(countPendingOperations(db)).toBe(0);
  const comparedAt = findOperationLogHead(db);

  logFolder(db, 'New');
  // A mirror takes the end of the log it compared at for its last entry, which the next names.
  expect(readLoggedEntries(db)).toMatchObject([
    { previousHash: comparedAt?.lastHash, sequence: (comparedAt?.lastSequence ?? 0) + 1 },
  ]);
  expect(pull(db, comparedAt?.lastSequence ?? 0)).toMatchObject({ kind: 'entries' });
});
