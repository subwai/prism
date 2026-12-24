import { closeHostDatabase, openHostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord } from '#operations/__tests__/test-operations';
import { readLibraryEntriesPage } from '#operations/for-mirrors/library-entries-page';
import { appendOperation } from '#operations/operation-log';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { expect, onTestFinished, test } from 'vitest';

test('lists every file and folder, and says where the log was', async () => {
  const hostDb = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(hostDb));

  const catalogRows: HostCatalogEntryRecord[] = [
    { entry: 1, id: 'Trips', inode: '1', kind: 0, modifiedMs: 1000, size: null },
    { entry: 2, id: 'Trips/beach.jpg', inode: '2', kind: 1, modifiedMs: 2000, size: 2048 },
    { entry: 3, id: 'Trips/Later', inode: '3', kind: 0, modifiedMs: 1000, size: null },
    { entry: 4, id: 'Trips/Later/notes.txt', inode: '4', kind: 2, modifiedMs: 3000, size: 12 },
  ];
  const runtime = {
    library: { catalog: { committed: () => Promise.resolve() } },
    listEntriesAfter: (after: number, limit: number) =>
      catalogRows.filter((row) => row.entry > after).slice(0, limit),
  } as unknown as HostLibraryRuntime;

  const owner = pairDevice(hostDb, 'owner-mac');
  const readPage = (after: number | null) =>
    readLibraryEntriesPage({
      db: hostDb,
      deviceId: owner.deviceId,
      nowMs: 0,
      request: { after },
      runtime,
    });
  const { entries, logEnd, next } = await readPage(null);
  expect(entries.toSorted((left, right) => left.path.localeCompare(right.path))).toEqual([
    { kind: 'folder', path: 'Trips' },
    {
      kind: 'file',
      modifiedTimeMs: 2000,
      path: 'Trips/beach.jpg',
      sizeBytes: 2048,
    },
    { kind: 'folder', path: 'Trips/Later' },
    {
      kind: 'file',
      modifiedTimeMs: 3000,
      path: 'Trips/Later/notes.txt',
      sizeBytes: 12,
    },
  ]);
  expect(logEnd).toBeNull();
  expect(next).toBeNull();

  keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner });
  appendOperation(hostDb, {
    change: { kind: 'add-folder', path: 'New' },
    recordedAtMs: 0,
    source: 'prism',
    writer: { epoch: 1, primaryNumber: 1 },
  });
  // A later page says nothing of how far the mirror has got; the first one holds the log for it.
  await readPage(1);
  expect(findLowestMirrorConfirmation(hostDb)).toBe(0);
  expect((await readPage(null)).logEnd).toMatchObject({ epoch: 1, sequence: 1 });
  expect(findLowestMirrorConfirmation(hostDb)).toBe(1);
});
