import { MEDIA, openPrimaryLibrary, TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { findFileContents } from '#repositories/file-contents';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';

/** Polls until the operation log holds at least `count` entries. */
async function waitForEntries(
  hostDb: Parameters<typeof readLoggedEntries>[0],
  count: number,
  timeoutMs = 10_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = readLoggedEntries(hostDb);
    if (entries.length >= count) {
      return entries;
    }
    // oxlint-disable-next-line no-await-in-loop -- waiting for OS watcher + quiet window
    await sleep(50);
  }
  throw new Error(
    `Expected at least ${count} logged entries; got ${readLoggedEntries(hostDb).length}.`,
  );
}

describe('logging outside changes on a primary host', () => {
  it(
    'logs outside file add, modification, empty folder add, and deletion with source "outside"',
    { timeout: 20_000 },
    async () => {
      const { hostDb, root } = await openPrimaryLibrary(
        { 'Trips/existing.jpg': MEDIA.photo },
        { outsideQuietTimeMs: 80 },
      );
      const laptop = pairDevice(hostDb, 'laptop');
      keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });

      // Wait briefly so the OS watcher is settled on the temp root before mutating disk.
      await sleep(150);

      // 1. Add a new photo outside Prism.
      await writeFile(path.join(root, 'Trips/added.jpg'), MEDIA.photo);
      const afterAdd = await waitForEntries(hostDb, 1);
      expect(afterAdd[0]).toMatchObject({
        change: { kind: 'add-file', path: 'Trips/added.jpg' },
        source: 'outside',
      });
      expect(findFileContents(hostDb, 'Trips/added.jpg')).not.toBeNull();

      // 2. Modify an existing photo outside Prism.
      await writeFile(path.join(root, 'Trips/added.jpg'), Buffer.from('rewritten outside prism'));
      const afterEdit = await waitForEntries(hostDb, 2);
      expect(afterEdit[1]).toMatchObject({
        change: { kind: 'change-file', path: 'Trips/added.jpg' },
        source: 'outside',
      });

      // 3. Create an empty folder outside Prism.
      await mkdir(path.join(root, 'Trips/EmptyFolder'));
      const afterFolder = await waitForEntries(hostDb, 3);
      expect(afterFolder[2]).toMatchObject({
        change: { kind: 'add-folder', path: 'Trips/EmptyFolder' },
        source: 'outside',
      });

      // 4. Delete the modified photo outside Prism (also cleans up kept file_contents).
      await rm(path.join(root, 'Trips/added.jpg'));
      const afterDelete = await waitForEntries(hostDb, 4);
      expect(afterDelete[3]).toMatchObject({
        change: { kind: 'delete', path: 'Trips/added.jpg', target: { kind: 'file' } },
        source: 'outside',
      });
      expect(findFileContents(hostDb, 'Trips/added.jpg')).toBeNull();
    },
  );
});
