import { MEDIA, openPrimaryLibrary, TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord } from '#operations/__tests__/test-operations';
import { readLibraryEntriesPage } from '#operations/library-entries-page';
import { appendOperation } from '#operations/operation-log';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { expect, test } from 'vitest';

test('lists every file and folder, and says where the log was', async () => {
  const { hostDb, runtime } = await openPrimaryLibrary({
    'Trips/Later/notes.txt': Buffer.from('pack a towel'),
    'Trips/beach.jpg': MEDIA.photo,
  });
  const owner = pairDevice(hostDb, 'owner-mac');
  const readPage = (after: number | null) =>
    readLibraryEntriesPage({
      db: hostDb,
      deviceId: owner.deviceId,
      hostKey: TEST_HOST_KEY,
      nowMs: 0,
      request: { after },
      runtime,
    });
  const { entries, logEnd, next } = await readPage(null);
  expect(entries.toSorted((left, right) => left.path.localeCompare(right.path))).toEqual([
    { kind: 'folder', path: 'Trips' },
    {
      kind: 'file',
      modifiedTimeMs: expect.any(Number),
      path: 'Trips/beach.jpg',
      sizeBytes: MEDIA.photo.length,
    },
    { kind: 'folder', path: 'Trips/Later' },
    {
      kind: 'file',
      modifiedTimeMs: expect.any(Number),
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
