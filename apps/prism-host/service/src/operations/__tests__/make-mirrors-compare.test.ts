import { type HostDatabase, openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import {
  keepTestPrimaryRecord,
  logAddedFolder,
  readLoggedEntries,
} from '#operations/__tests__/test-operations';
import { readOperationPage } from '#operations/for-mirrors/operation-page';
import { makeMirrorsCompare } from '#operations/make-mirrors-compare';
import { findOperationLogHead } from '#repositories/operation-log-head';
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
    logAddedFolder(db, { hostKey: TEST_HOST_KEY, path: `Folder ${index}` });
  }
  return db;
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

test('carries the log on after the comparison', () => {
  const db = makePrimary(2);
  makeMirrorsCompare(db);
  const comparedAt = findOperationLogHead(db)?.lastSequence ?? 0;
  logAddedFolder(db, { hostKey: TEST_HOST_KEY, path: 'New' });
  // A mirror takes the end of the log it compared at for its last entry, which the next follows.
  expect(readLoggedEntries(db)).toMatchObject([{ sequence: comparedAt + 1 }]);
  expect(pull(db, comparedAt)).toMatchObject({ kind: 'entries' });
});
