import { closeHostDatabase, openHostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, logAddedFolder } from '#operations/__tests__/test-operations';
import { readLibraryEntriesPage } from '#operations/for-mirrors/library-entries-page';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import type { EntryWithSidecar } from '@prism/catalog';
import { expect, onTestFinished, test } from 'vitest';

test('lists every file and folder, with photos’ sidecars, and says where the log was', async () => {
  const hostDb = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(hostDb));

  const folderRow = { kind: 'directory', modifiedMs: 1000, sidecar: null, size: null } as const;
  const catalogRows: EntryWithSidecar[] = [
    { ...folderRow, entry: 1, id: 'Trips', inode: '1' },
    {
      entry: 2,
      id: 'Trips/beach.jpg',
      inode: '2',
      kind: 'image',
      modifiedMs: 2000,
      sidecar: { modifiedMs: 2500, name: 'beach.xmp', size: 64 },
      size: 2048,
    },
    { ...folderRow, entry: 3, id: 'Trips/Later', inode: '3' },
    {
      entry: 4,
      id: 'Trips/Later/notes.txt',
      inode: '4',
      kind: 'file',
      modifiedMs: 3000,
      sidecar: null,
      size: 12,
    },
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
    { kind: 'file', modifiedTimeMs: 2500, path: 'Trips/beach.xmp', sizeBytes: 64 },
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
  logAddedFolder(hostDb, { hostKey: TEST_HOST_KEY, path: 'New' });
  // A later page says nothing of how far the mirror has got; the first one holds the log for it.
  await readPage(1);
  expect(findLowestMirrorConfirmation(hostDb)).toBe(0);
  expect((await readPage(null)).logEnd).toMatchObject({ epoch: 1, sequence: 1 });
  expect(findLowestMirrorConfirmation(hostDb)).toBe(1);
});
