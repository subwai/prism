import { closeHostDatabase, openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { logChanges } from '#operations/operation-log';
import type { OperationChange } from '@prism/sync';
import { expect, onTestFinished, test } from 'vitest';

test('leaves out a change it can’t hold, and numbers the others without a gap', () => {
  const db = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(db));
  const owner = pairDevice(db, 'owner-mac', 'owner');
  keepTestPrimaryRecord(db, { hostKey: TEST_HOST_KEY, owner });
  const changes = ['A', '../elsewhere', 'B'].map((folder): OperationChange => ({
    kind: 'add-folder',
    path: folder,
  }));
  logChanges(db, { changes, hostKey: TEST_HOST_KEY, nowMs: 0, source: 'outside' });
  expect(readLoggedEntries(db)).toMatchObject([
    { change: { path: 'A' }, sequence: 1 },
    { change: { path: 'B' }, sequence: 2 },
  ]);
});
